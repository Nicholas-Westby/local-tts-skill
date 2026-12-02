// Find voice settings that meet delivery targets, by measuring instead of listening.
//
//   node scripts/tune.ts --targets confident-presenter --voice af_heart --script script.txt --out out/tuned.wav
//   node scripts/tune.ts --targets "pace=150..175,range>=12,fall<=-2" --gender f --text "..." --out out/tuned.wav
//
// Targets are a persona's name (see say.ts --list) or ranges for pitch (Hz), range (semitones), pace (words
// per minute), pauses (seconds) and fall (sentence endings, semitones). Each round renders the script, checks
// it as check.ts does, and moves the one control that owns each missed target: the pitch, range, pace and
// fall sliders (then --speed, once the pace slider is at its limit), and for pauses the gap between sentences,
// which are split apart for it. It aims a little inside each range, because two renders with the same
// settings differ slightly. The best round is written to --out; `say.ts --persona OUT.json` speaks any
// other script with the same settings.
//
//   --voice auto        (default) the voices whose own delivery is closest to the targets, among those
//                       graded C or better; or one voice, or several separated by commas (a file per voice)
//   --gender m|f        with auto: only male or only female voices
//   --tries 1           with auto: how many of the closest voices to tune
//   --rounds 6          most adjustments per voice
//   --gap, --split-sentences, --precision, --threads   as in say.ts
//
// Exit status: 0 when the best voice meets every target and its checks do not fail, else 1.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readArgs } from "./lib/cli.ts";
import { Kokoro, type Precision, SAMPLE_RATE, type Slider } from "./lib/kokoro.ts";
import { ASSETS } from "./lib/paths.ts";
import { type Metric, type Target, parseTargets, score } from "./lib/personas.ts";
import { type Produced, produce, writeClip } from "./lib/render.ts";
import { type Report, describeReport, verify } from "./lib/verify.ts";

type Control = Slider | "gap";
// Which control owns each measurement, and what one step of it does (pitch in semitones; the average over the
// voices it was measured on). The real effect on this voice is learned from round to round.
const OWNER: Record<Metric, [Control, number]> = {
  f0_median_hz: ["pitch", 3.8],
  f0_range_st: ["range", 1.28],
  words_per_min: ["pace", 19.3],
  final_fall_st: ["fall", 0.72],
  pause_mean_s: ["gap", 0.7],
};
// Speech stayed intelligible well beyond these; pitch is held tighter because it changes who seems to be speaking.
const LIMITS: Record<Control, [number, number]> = { pitch: [-2, 2], range: [-4, 6], pace: [-4, 4], fall: [-4, 4], gap: [0.12, 2] };
const SPEEDS = [0.8, 1.25];
// How far inside a target to aim: about twice the difference between two renders with the same settings.
const MARGIN: Record<Metric, number> = { f0_median_hz: 0.3, f0_range_st: 0.7, words_per_min: 4, final_fall_st: 0.8, pause_mean_s: 0.04 };

const { values: args } = readArgs(import.meta.url, {
  options: {
    targets: { type: "string" },
    voice: { type: "string", default: "auto" },
    gender: { type: "string" },
    tries: { type: "string", default: "1" },
    text: { type: "string" },
    script: { type: "string" },
    out: { type: "string" },
    rounds: { type: "string", default: "6" },
    gap: { type: "string", default: "0.3" },
    "split-sentences": { type: "boolean", default: false },
    precision: { type: "string" },
    threads: { type: "string" },
  },
});

function fail(message: string): never {
  console.error(`tune.ts: ${message}`);
  process.exit(2);
}

/** Pitch is compared in semitones; everything else in its own unit. */
const axis = (key: Metric, value: number | null | undefined) => (value === null || value === undefined ? null : key === "f0_median_hz" ? 12 * Math.log2(value) : value);

/** How far to move a measurement, and whether it already sits comfortably inside its target. */
function aim(target: Target, value: number | undefined): [move: number, comfortable: boolean] {
  const [v, lo, hi] = [axis(target.key, value), axis(target.key, target.lo), axis(target.key, target.hi)];
  if (v === null) return [0, false];
  let margin = MARGIN[target.key];
  if (lo !== null && hi !== null) {
    margin = Math.min(margin, (hi - lo) / 4);
    return v >= lo + margin && v <= hi - margin ? [0, true] : [(lo + hi) / 2 - v, false];
  }
  if (lo !== null) return v >= lo + margin ? [0, true] : [lo + 2 * margin - v, false];
  return v <= hi! - margin ? [0, true] : [hi! - 2 * margin - v, false];
}

/** Distance outside a target, in steps of the control that owns it (0 when met). */
function outside(target: Target, value: number | undefined): number {
  const [v, lo, hi] = [axis(target.key, value), axis(target.key, target.lo), axis(target.key, target.hi)];
  if (v === null) return 99;
  return Math.max(0, lo === null ? 0 : lo - v, hi === null ? 0 : v - hi) / OWNER[target.key][1];
}

const voiceSpec = (timbre: string, steps: Record<Slider, number>) => {
  const parts = (["range", "pace", "pitch", "fall"] as const).filter((name) => Math.abs(steps[name]) >= 0.005).map((name) => `${name}=${steps[name] > 0 ? "+" : ""}${Number(steps[name].toFixed(2))}`);
  return parts.length ? [`timbre=${timbre}`, ...parts].join(";") : timbre;
};

interface Round {
  voice: string;
  steps: Record<Slider, number>;
  speed: number;
  gap: number;
  split: boolean;
  made: Produced;
  report: Report;
  met: number;
  comfortable: number;
  outside: number;
  change: number;
  trusted: boolean;
}

try {
  if (!args.targets) fail("--targets is required: a persona's name or ranges such as \"pace=150..175,range>=12,fall<=-2\"");
  if ((args.text === undefined) === (args.script === undefined)) fail("give exactly one of --text or --script");
  if (!args.out?.endsWith(".wav")) fail("--out FILE.wav is required");
  if (args.gender !== undefined && args.gender !== "m" && args.gender !== "f") fail("--gender is m or f");
  const set = parseTargets(args.targets);
  const source = args.script === undefined ? args.text! : readFileSync(args.script, "utf8");
  const startGap = Number(args.gap);
  const wantsPauses = set.targets.some((t) => t.key === "pause_mean_s");
  const engine = await Kokoro.load({ precision: args.precision as Precision | undefined, threads: args.threads === undefined ? undefined : Number(args.threads) });

  let voices = args.voice!.split(",").map((v) => v.trim()).filter(Boolean);
  if (args.voice === "auto") {
    // Rank the English voices by how many slider steps their own delivery is from the targets (pauses are set by the gap, not the voice).
    // Voices whose training data Kokoro itself grades D or F are left out: nothing here can hear what that costs.
    const table: Record<string, Partial<Record<Metric, number>> & { grade: string }> = JSON.parse(readFileSync(join(ASSETS, "voices.json"), "utf8"));
    const ranked = Object.entries(table)
      .filter(([name, own]) => (!args.gender || name[1] === args.gender) && !/^[DF]/.test(own.grade))
      .map(([name, own]): [number, string] => [set.targets.filter((t) => t.key !== "pause_mean_s").reduce((sum, t) => sum + outside(t, own[t.key]), 0), name])
      .sort((a, b) => a[0] - b[0]);
    console.log(`closest voices before tuning (slider steps from the targets): ${ranked.slice(0, 6).map(([steps, name]) => `${name} ${Number(steps.toFixed(1))}`).join(", ")}`);
    voices = ranked.slice(0, Math.max(1, Number(args.tries))).map(([, name]) => name);
  }
  for (const voice of voices) engine.style(voice); // an unknown voice fails here

  const results: { timbre: string; best: Round; bestRound: number; rounds: number }[] = [];
  for (const timbre of voices) {
    console.log(`${set.label} on ${timbre}:`);
    const steps: Record<Slider, number> = { pitch: 0, range: 0, pace: 0, fall: 0 };
    let gap = startGap;
    let speed = 1;
    const split = args["split-sentences"] || wantsPauses;
    const effect = Object.fromEntries(Object.values(OWNER)) as Record<Control, number>;
    const damping: Record<Control, number> = { pitch: 0.85, range: 0.85, pace: 0.85, fall: 0.85, gap: 0.85 };
    const history: Round[] = [];
    const maxRounds = Number(args.rounds);

    for (let round = 0; ; round++) {
      const voice = voiceSpec(timbre, steps);
      const made = await produce(engine, source, { voice, gap, splitSentences: split, speed });
      const report = await verify(made.audio, SAMPLE_RATE, made.spoken, { voice, words: made.words, segments: made.segments, cues: made.cues, fit: made.fit });
      const scored = score(report.delivery, set);
      const aims = set.targets.map((t) => aim(t, report.delivery[t.key]));
      const baseline = history[0]?.report.wer ?? report.wer ?? 0;
      history.push({
        voice, steps: { ...steps }, speed, gap, split, made, report,
        met: scored.met,
        comfortable: aims.filter(([, ok]) => ok).length,
        outside: set.targets.reduce((sum, t) => sum + outside(t, report.delivery[t.key]), 0),
        change: Object.values(steps).reduce((sum, v) => sum + Math.abs(v), 0) + Math.abs(gap - startGap) / 0.3 + Math.abs(speed - 1) / 0.05,
        trusted: report.status !== "fail" && (report.wer ?? 0) <= baseline + 0.03, // settings that garble words are not kept
      });
      const flags = report.checks.filter((c) => c.status === "warn" || c.status === "fail").map((c) => c.name);
      console.log(
        `  round ${round}: ${scored.met} of ${scored.of} targets   ` +
          scored.rows.map((r) => `${r.name} ${r.value ?? "?"} ${r.unit}${r.met ? "" : " (miss)"}`).join("  ") +
          `   [${voice}${speed === 1 ? "" : `, speed ${speed}`}${wantsPauses ? `, gap ${gap} s` : ""}]${flags.length ? `   check: ${flags.join(", ")}` : ""}`,
      );

      // Learn what each control really did to its measurement since the last round.
      const previous = history[history.length - 2];
      if (previous) {
        for (const t of set.targets) {
          const control = OWNER[t.key][0];
          const moved = control === "gap" ? gap - previous.gap : steps[control] - previous.steps[control];
          const [a, b] = [axis(t.key, previous.report.delivery[t.key]), axis(t.key, report.delivery[t.key])];
          if (a === null || b === null || Math.abs(moved) < 0.15) continue;
          const seen = (b - a) / moved;
          if (seen <= 0) damping[control] = Math.max(0.4, damping[control] * 0.6); // moved the wrong way: go more carefully
          else effect[control] = Math.min(Math.max(seen, 0.35 * OWNER[t.key][1]), 3 * OWNER[t.key][1]);
        }
      }
      if (aims.every(([, ok]) => ok) || round >= maxRounds) break;

      // Move each control toward its target.
      let changed = false;
      set.targets.forEach((t, i) => {
        const [move, ok] = aims[i];
        if (ok || move === 0) return;
        const control = OWNER[t.key][0];
        const now = control === "gap" ? gap : steps[control];
        const next = Number(Math.min(Math.max(now + (damping[control] * move) / effect[control], LIMITS[control][0]), LIMITS[control][1]).toFixed(2));
        if (next === now) {
          // The pace slider has no more to give: change the speaking rate itself.
          const rate = Number(Math.min(Math.max(speed * (1 + (damping.pace * move) / report.delivery.words_per_min!), SPEEDS[0]), SPEEDS[1]).toFixed(2));
          if (control === "pace" && rate !== speed) [speed, changed] = [rate, true];
          return;
        }
        changed = true;
        if (control === "gap") gap = next;
        else steps[control] = next;
      });
      if (!changed) {
        console.log("  every control that could help is at its limit");
        break;
      }
    }
    // Best: words intact, most targets met, most met with room to spare, closest to the rest, least change to the voice.
    const rank = (r: Round) => [Number(r.trusted), r.met, r.comfortable, -r.outside, -r.change];
    const best = history.reduce((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      const i = x.findIndex((v, k) => v !== y[k]);
      return i >= 0 && y[i] > x[i] ? b : a;
    });
    results.push({ timbre, best, bestRound: history.indexOf(best), rounds: history.length - 1 });
  }

  results.sort((a, b) => b.best.met - a.best.met || b.best.comfortable - a.best.comfortable || a.best.change - b.best.change);
  for (const { timbre, best, bestRound, rounds } of results) {
    const wav = results.length === 1 ? args.out! : args.out!.replace(/\.wav$/, `-${timbre}.wav`);
    const settings = { voice: best.voice, gap: best.gap, splitSentences: best.split, speed: best.speed };
    writeClip(wav, best.made, source, settings, { targets: args.targets, model: `Kokoro-82M v1.0 ONNX ${engine.precision}` });
    const scored = score(best.report.delivery, set);
    console.log(`\n${timbre}: best was round ${bestRound} of ${rounds}`);
    for (const line of describeReport(wav, best.report, scored)) console.log(line);
    const same = [`--voice "${best.voice}"`];
    if (best.speed !== 1) same.push(`--speed ${best.speed}`);
    if (best.gap !== 0.3) same.push(`--gap ${best.gap}`);
    if (best.split) same.push("--split-sentences");
    console.log(`  this voice on any script: node ${process.argv[1].replace(/tune\.ts$/, "say.ts")} --persona ${wav.replace(/\.wav$/, ".json")} --script FILE --out FILE.wav`);
    console.log(`  (--persona here stands for ${same.join(" ")})`);
  }
  const { best } = results[0];
  process.exit(best.trusted && best.met === set.targets.length ? 0 : 1);
} catch (error) {
  fail((error as Error).message);
}
