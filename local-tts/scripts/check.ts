// Check a clip in a few seconds, without listening to it.
//
//   node scripts/check.ts out/intro.wav                              a clip made by say.ts (reads out/intro.json)
//   node scripts/check.ts out/intro.wav --persona confident-presenter
//   node scripts/check.ts out/intro.wav --targets "pace=150..175,fall<=-2"     (pitch Hz, range st, pace wpm, pauses s, fall st)
//   node scripts/check.ts any.wav --text "What it should say."       a WAV from anywhere
//
// Checks: a speech recogniser hears every word of the script; word times line up with the sound; no clipping;
// loudness; the pauses that were asked for are there; no stalls; a plausible amount of speech for the text.
// Then the delivery in numbers (pitch, pitch range, pace, pauses, sentence endings) and, for a persona, how it
// compares with the targets. A clip made with a persona or by tune.ts is scored against its own targets by default.
//
//   --no-recognise    skip the speech recogniser (the check then takes about a second)
//   --threads 4       CPU threads for the recogniser (speed only)
//   --json FILE       write the full report
//
// Exit status: 0 pass, 1 warnings (or a missed target that was asked for with --persona/--targets), 2 failures.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readWav } from "./lib/audio.ts";
import { readArgs } from "./lib/cli.ts";
import { parse, plainText } from "./lib/markup.ts";
import { PERSONAS, parseTargets, score } from "./lib/personas.ts";
import { type Sidecar, describeReport, verify } from "./lib/verify.ts";

const { values: args, positionals } = readArgs(import.meta.url, {
  allowPositionals: true,
  allowNegative: true,
  options: {
    text: { type: "string" },
    persona: { type: "string" },
    targets: { type: "string" },
    recognise: { type: "boolean" },
    json: { type: "string" },
    threads: { type: "string" },
  },
});

function fail(message: string): never {
  console.error(`check.ts: ${message}`);
  process.exit(2);
}

try {
  if (positionals.length !== 1) fail("give one WAV file");
  const wav = positionals[0];
  const sidecarPath = wav.replace(/\.wav$/, ".json");
  const sidecar: Sidecar = existsSync(sidecarPath) ? JSON.parse(readFileSync(sidecarPath, "utf8")) : {};
  // A clip's own script keeps its [word](/phonemes/) markup, so a word is compared as it was meant to sound.
  const text = args.text ?? sidecar.spoken ?? (sidecar.script === undefined ? sidecar.text : plainText(parse(sidecar.script)));
  if (!text) fail(`no text to check against: pass --text, or keep ${sidecarPath} next to the WAV`);
  if (args.text !== undefined && args.text !== sidecar.text) sidecar.words = sidecar.segments = sidecar.cues = sidecar.fit = undefined; // the times belong to another text

  // Targets: --targets, else --persona, else whatever the clip was made for.
  const spec = args.targets ?? args.persona ?? sidecar.targets ?? sidecar.persona;
  let targets = spec === undefined ? undefined : parseTargets(PERSONAS[spec]?.targets ?? spec);
  // Where {at:T} marks place the passages, the silences between them belong to the video, not to the delivery.
  const timed = (sidecar.fit ?? []).some((row) => row.target_s !== null);
  if (targets && timed) targets = { ...targets, targets: targets.targets.filter((t) => t.key !== "words_per_min" && t.key !== "pause_mean_s") };

  const { audio, sampleRate } = readWav(wav);
  const report = await verify(audio, sampleRate, text, sidecar, { recognise: args.recognise, threads: args.threads === undefined ? undefined : Number(args.threads) });
  const scored = targets && score(report.delivery, targets);
  describeReport(wav, report, scored).forEach((line, i) => console.log(i ? line : line.replace(/\)$/, `, peak memory ${Math.round(process.resourceUsage().maxRSS / 1024)} MB)`)));
  if (scored && timed) console.log("    pace and pauses are not scored: the {at:T} marks set them");
  if (new Set((sidecar.segments ?? []).map((segment) => segment.voice)).size > 1) console.log("    more than one voice: the delivery line describes them together");
  if (args.json) writeFileSync(args.json, JSON.stringify({ ...report, ...(scored ? { targets: scored } : {}) }, null, 1));
  const asked = args.persona !== undefined || args.targets !== undefined;
  process.exit(report.status === "fail" ? 2 : report.status === "warn" || (asked && scored && scored.met < scored.of) ? 1 : 0);
} catch (error) {
  fail((error as Error).message);
}
