// Speak a script: writes OUT.wav (24 kHz mono) and OUT.json (the time of every word, cue and segment).
//
//   node scripts/say.ts --text "Hello there." --out out/hello.wav
//   node scripts/say.ts --script script.txt --persona excited-explainer --out out/intro.wav
//   node scripts/say.ts --script script.txt --voice "timbre=af_heart;pace=-1;fall=-2" --out out/intro.wav
//   node scripts/say.ts --list                      personas, and every voice with its measured delivery
//   node scripts/say.ts --text "Kokoro, by Novalume." --phonemes      how each word will be pronounced (no audio)
//
// Options (an explicit option wins over the persona's value):
//   --persona NAME       voice and pacing preset; or the .json of an earlier clip, to reuse its voice and pacing
//   --voice SPEC         a voice, a blend "a*0.7+b*0.3", or "timbre=VOICE;pitch=N;range=N;pace=N;fall=N"
//   --pacing teaching    vary sentence speed and beats by content. Also conversational or steady
//   --cast SPEC          "Ada=patient-teacher,Sam=curious-host" for lines like "Ada: Hello." or a cast/clip JSON file
//   --lexicon FILE.json  map written words to spoken words or /phonemes/. Inline links take precedence
//   --sample             only the preflight selection. Use preflight.ts to also check the audio
//   --speed 1.0          speaking-rate multiplier
//   --gap 0.3            silence between segments without a {pause:x} of their own
//   --paragraph-gap 1.0  silence between paragraphs (a blank line in the script); default: 1.75 times the pause
//                        the clip makes after a sentence (0.7 to 2 s)
//   --split-sentences    make every sentence a segment, so --gap applies between sentences
//   --duration 32        pad the end with silence to this many seconds (the length of a video)
//   --no-master          skip mastering (high-pass, light compression, loudness, peak limit)
//   --lufs -16           loudness target for mastering
//   --emph-db 3          level lift for {emph} words
//   --max-speed 1.3      with {at:T}: fastest rate a block may be re-spoken at to fit its window
//   --min-gap 0.12       with {at:T}: silence kept before each mark
//   --precision fp32     or int8: twice the speed and a quarter less memory, but audio that quality models rate
//                        clearly lower: a fallback, not a default (needs setup.ts --int8)
//   --threads N          CPU threads (default: up to 4)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { concat, round, silence } from "./lib/audio.ts";
import { castFrom, pacing } from "./lib/direction.ts";
import { describePreflight, preflight } from "./lib/preflight.ts";
import { readArgs } from "./lib/cli.ts";
import { Kokoro, type Precision, SAMPLE_RATE } from "./lib/kokoro.ts";
import { ASSETS } from "./lib/paths.ts";
import { type Pacing, PERSONAS, TARGETS, targetSpec } from "./lib/personas.ts";
import { type Settings, produceScript, readScript, scriptTokens, writeClip } from "./lib/render.ts";

const { values: args } = readArgs(import.meta.url, {
  allowNegative: true,
  options: {
    text: { type: "string" },
    script: { type: "string" },
    out: { type: "string" },
    persona: { type: "string" },
    pacing: { type: "string" },
    cast: { type: "string" },
    lexicon: { type: "string" },
    sample: { type: "boolean" },
    voice: { type: "string" },
    speed: { type: "string" },
    gap: { type: "string" },
    "paragraph-gap": { type: "string" },
    duration: { type: "string" },
    "split-sentences": { type: "boolean" },
    master: { type: "boolean" },
    lufs: { type: "string" },
    "emph-db": { type: "string" },
    "max-speed": { type: "string" },
    "min-gap": { type: "string" },
    precision: { type: "string" },
    threads: { type: "string" },
    list: { type: "boolean" },
    phonemes: { type: "boolean" },
  },
});

function fail(message: string): never {
  console.error(`say.ts: ${message}`);
  process.exit(2);
}
function numberArg(name: keyof typeof args): number | undefined {
  const raw = args[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (typeof raw !== "string" || raw.trim() === "" || !Number.isFinite(value)) fail(`--${name} needs a number, got "${raw}"`);
  return value;
}

try {
  const engineOptions = { textOnly: !!(args.list || args.phonemes || (args.sample && !args.out)), precision: args.precision as Precision | undefined, threads: numberArg("threads") };
  if (args.sample && (args.list || args.phonemes)) fail("use preflight without --list or --phonemes");
  if (args.list) {
    console.log("Personas (--persona NAME):");
    for (const [name, p] of Object.entries(PERSONAS)) console.log(`  ${name.padEnd(26)} ${TARGETS[p.targets].who}: ${p.about}\n  ${"".padEnd(26)} voice ${p.voice}\n  ${"".padEnd(26)} targets ${targetSpec(TARGETS[p.targets])}`);
    const voices = (await Kokoro.load(engineOptions)).voiceNames;
    const measured: Record<string, { grade: string; f0_median_hz: number; f0_range_st: number; words_per_min: number; final_fall_st: number }> = JSON.parse(readFileSync(join(ASSETS, "voices.json"), "utf8"));
    console.log("\nEnglish voices (--voice NAME; a = American, b = British, f = female, m = male), unmodified.");
    console.log("Grade = Kokoro's own rating of the training data behind the voice (A best); the rest was measured.");
    for (const [name, m] of Object.entries(measured)) {
      console.log(`  ${name.padEnd(12)} grade ${m.grade.padEnd(2)}   pitch ${String(m.f0_median_hz).padStart(3)} Hz   range ${m.f0_range_st.toFixed(1).padStart(4)} st   pace ${m.words_per_min} wpm   sentence endings ${m.final_fall_st > 0 ? "+" : ""}${m.final_fall_st} st`);
    }
    console.log("Other languages' voices also speak English, with an accent:\n  " + voices.filter((v) => !/^[ab][fm]_/.test(v)).join(" "));
    process.exit(0);
  }

  if ((args.text === undefined) === (args.script === undefined)) fail("give exactly one of --text or --script");
  const out = args.out ?? "";
  if (!args.phonemes && !(args.sample && !out) && !out.endsWith(".wav")) fail("--out FILE.wav is required");
  // A persona is a preset by name, or the settings of an earlier clip (its .json): a voice tune.ts found, used again.
  let preset: { voice: string; gap?: number; paragraphGap?: number; splitSentences?: boolean; speed?: number; pacing?: Pacing; fixedGap?: boolean } | undefined;
  let madeFor: Record<string, string> = {};
  if (args.cast !== undefined && (args.persona !== undefined || args.voice !== undefined)) fail("set each persona or voice in --cast instead of a global --persona or --voice");
  if (args.persona !== undefined && Object.hasOwn(PERSONAS, args.persona)) {
    preset = PERSONAS[args.persona];
    madeFor = { persona: args.persona };
  } else if (args.persona?.endsWith(".json") && existsSync(args.persona)) {
    const clip = JSON.parse(readFileSync(args.persona, "utf8"));
    if (clip?.cast) fail(`reuse the speakers with --cast ${args.persona}`);
    if (typeof clip?.voice !== "string") fail(`${args.persona} is not the .json that say.ts or tune.ts writes next to a clip`);
    preset = { voice: clip.voice, gap: clip.gap, paragraphGap: clip.paragraph_gap, splitSentences: clip.split_sentences, speed: clip.speed, pacing: clip.pacing, fixedGap: clip.fixed_gap };
    madeFor = clip.targets ? { targets: clip.targets } : clip.persona ? { persona: clip.persona } : {};
  } else if (args.persona !== undefined) fail(`unknown persona "${args.persona}"; choose from: ${Object.keys(PERSONAS).join(", ")}, or give the .json of an earlier clip`);
  const source = args.script === undefined ? args.text! : readFileSync(args.script, "utf8");
  const voice = args.voice ?? preset?.voice ?? "af_heart";
  const rhythm = args.pacing === undefined ? preset?.pacing : pacing(args.pacing);
  const settings: Settings = {
    pacing: rhythm,
    cast: args.cast === undefined ? undefined : castFrom(args.cast),
    lexicon: args.lexicon === undefined ? undefined : JSON.parse(readFileSync(args.lexicon, "utf8")),
    fixedGap: args.gap !== undefined || preset?.fixedGap,
    voice,
    speed: numberArg("speed") ?? preset?.speed ?? 1,
    gap: numberArg("gap") ?? (args.pacing && args.pacing !== preset?.pacing ? undefined : preset?.gap) ?? (rhythm === "teaching" ? 0.61 : 0.3),
    paragraphGap: numberArg("paragraph-gap") ?? (numberArg("gap") === undefined ? preset?.paragraphGap : undefined),
    splitSentences: args["split-sentences"] ?? (args.pacing && args.pacing !== "steady" ? true : preset?.splitSentences),
    master: args.master ?? true,
    lufs: numberArg("lufs") ?? -16,
    emphDb: numberArg("emph-db") ?? 3,
    maxSpeed: numberArg("max-speed") ?? 1.3,
    minGap: numberArg("min-gap") ?? 0.12,
  };

  if (settings.speed! <= 0 || settings.gap! < 0 || (settings.paragraphGap ?? 0) < 0) fail("use a positive speed and nonnegative gaps");
  const loadStarted = performance.now();
  const engine = await Kokoro.load(engineOptions);
  if (!settings.cast) engine.style(voice); // an unknown voice fails here, before any synthesis
  const loadSeconds = (performance.now() - loadStarted) / 1000;
  const script = await readScript(engine, source, settings);
  if (args.phonemes) {
    let ended = false; // a blank line where a sentence ends, as the engine sees it: a voice that pauses after sentences pauses there
    const tokens = await scriptTokens(engine, script, voice, settings.speed);
    for (const [i, token] of tokens.entries()) {
      if (token.rating !== null && ended) console.log("");
      if (token.rating !== null) ended = false;
      if (token.ends) ended = true;
      if (token.rating === null) continue;
      // "4 p.m." at the end of a sentence: its full stop became the sentence's, and is shown with the word
      const text = token.text + (/\p{L}\.\p{L}/u.test(token.text) && !token.whitespace && tokens[i + 1]?.text === "." ? "." : "");
      const chosen = token.chosen ? `   chosen: ${token.chosen.is}; for the other reading (${token.chosen.otherIs}) write [${token.text}](/${token.chosen.other}/)` : "";
      console.log(`${text.padEnd(18)} /${token.phonemes}/${token.as ? `   read as: ${token.as}` : ""}${chosen}${token.rating === 1 ? "   guessed: not in the dictionary" : ""}${token.rating === 2 && /^\p{Lu}/u.test(token.text) ? "   second dictionary: check a name that matters" : ""}${token.spelled ? "   spelled out: in no dictionary" : ""}`);
    }
    process.exit(0);
  }
  const scan = args.sample ? preflight(engine, script) : undefined;
  if (scan && !out) {
    console.log(describePreflight(scan.report).join("\n"));
    process.exit(0);
  }
  if (scan && !scan.sample.segments.length) fail("no speech fits in the sample. Break up long tokens and check the script");
  const made = await produceScript(engine, scan?.sample ?? script, settings);
  const wanted = scan ? undefined : numberArg("duration");
  if (wanted !== undefined) {
    const spoken = made.audio.length / SAMPLE_RATE;
    if (spoken > wanted + 0.0005) made.notes.push(`the speech is ${spoken.toFixed(2)} s long, more than --duration ${wanted}: nothing was cut; shorten the script`);
    else made.audio = concat([made.audio, silence(wanted - spoken, SAMPLE_RATE)]);
  }
  const seconds = made.audio.length / SAMPLE_RATE;
  const peakMb = Math.round(process.resourceUsage().maxRSS / 1024);

  const sidecarPath = writeClip(out, made, scan ? made.spoken : source, settings, {
    ...(scan ? { preflight: scan.report } : madeFor),
    model: `Kokoro-82M v1.0 ONNX ${engine.precision}`,
    load_s: round(loadSeconds, 2),
    peak_rss_mb: peakMb,
  });

  const voices = [...new Set(made.segments.map((segment) => segment.voice))];
  if (scan) console.log(describePreflight(scan.report, made.words).join("\n"));
  console.log(
    `${out}: ${seconds.toFixed(1)} s${wanted !== undefined && made.words.length ? ` (speech ends at ${made.words[made.words.length - 1].e.toFixed(2)} s)` : ""}, ${made.words.length} words, ${voices.length > 1 ? `voices ${voices.join(", ")}` : `voice ${voices[0]}`}${args.persona ? ` (${args.persona})` : ""}; ` +
      `synthesized in ${made.synthSeconds.toFixed(1)} s (${(seconds / made.synthSeconds).toFixed(1)}x real time), peak memory ${peakMb} MB`,
  );
  console.log(`${sidecarPath}: word times${made.cues.length ? `, ${made.cues.length} cue${made.cues.length > 1 ? "s" : ""}` : ""}`);
  for (const note of made.notes) console.log(`  note: ${note}`);
  for (const row of made.fit ?? []) {
    if (row.target_s === null) continue;
    const miss = row.miss_ms! >= 0 ? `+${row.miss_ms}` : `${row.miss_ms}`;
    console.log(`  at ${row.target_s} s: starts ${row.start_s} s (${miss} ms), ends ${row.end_s} s, rate x${row.rate}${row.slack_s === null ? "" : `, ${row.slack_s} s to spare`}${row.fits ? "" : "  ** DOES NOT FIT: shorten the text, raise --max-speed or move the mark **"}`);
  }
  if (scan) process.exit(0);
  if (made.guessedWords.length) {
    // a word in capitals is guessed when it can be said ("NOVALUME"); some of those are letters all the same ("UNECE")
    const capitals = made.guessedWords.find((w) => /^[A-Z]{2,}$/.test(w));
    const letters = capitals ? `; if one in capitals is said as letters, write them apart: [${capitals}](=${[...capitals].join(" ")})` : "";
    console.log(`  not in the pronunciation dictionary, so guessed: ${made.guessedWords.join(", ")}. If one sounds wrong, spell it as [word](/phonemes/)${letters}.`);
  }
  if (made.namedWords.length) {
    console.log(`  names from the second dictionary, which has a few in a hundred wrong: ${made.namedWords.join(", ")}. Check the ones that matter.`);
  }
  if (made.spelledWords.length) {
    console.log(`  in capitals and in no dictionary, so spelled letter by letter: ${made.spelledWords.join(", ")}. If one is said as a word, write how it is said: [${made.spelledWords[0]}](=the words).`);
  }
  if (made.chosenWords.length) {
    console.log("  words with two readings, as chosen from the words around them. Check each against the meaning:");
    for (const c of made.chosenWords) console.log(`    ${c.word.padEnd(12)} ${c.is} /${c.phonemes}/ in "${c.near}"${c.times > 1 ? ` and ${c.times - 1} more` : ""}; for the other reading (${c.otherIs}) write [${c.word}](/${c.other}/)`);
  }
} catch (error) {
  fail((error as Error).message);
}
