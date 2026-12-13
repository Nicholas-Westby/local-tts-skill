# Using the library from TypeScript

The scripts are thin wrappers around `scripts/lib/`. Import from there to synthesize inside a program (one
model load for many clips). Run with Node 22.18+; imports need the `.ts` extension and may be absolute paths,
so the program can live anywhere: the library finds its packages and models in `~/.cache/local-tts` (or
`LOCAL_TTS_HOME`) by itself, once `scripts/setup.ts` has run.

```ts
import { Kokoro, SAMPLE_RATE } from "<skill>/scripts/lib/kokoro.ts";
import { PERSONAS, TARGETS, score } from "<skill>/scripts/lib/personas.ts";
import { produce, writeClip } from "<skill>/scripts/lib/render.ts";
import { verify } from "<skill>/scripts/lib/verify.ts";

const engine = await Kokoro.load();                       // { precision: "int8", threads: 4 } are optional
const persona = PERSONAS["calm-narrator"];                // settings: { voice, gap?, pacing?, splitSentences? }, plus `targets` and `about`
// voice: a name ("af_heart") or a slider spec ("timbre=bm_george;pace=-1.5"). Optional: speed (1), gap (0.3),
// splitSentences (false), master (true), lufs (-16), emphDb (3), maxSpeed (1.3), minGap (0.12): as in say.ts.
const settings = { voice: persona.voice, gap: persona.gap, pacing: persona.pacing, splitSentences: persona.splitSentences };

const script = "The harbour was quiet. {pause:0.8}{cue:boat}Then a boat came in.";   // markup as in SKILL.md
const made = await produce(engine, script, settings);
// made.audio     Float32Array, 24 kHz mono, mastered (seconds: made.audio.length / SAMPLE_RATE)
// made.words     [{ w, s, e }]: every word with its start and end in seconds
// made.cues      [{ name, word, t, target? }]      made.segments  [{ text, start, end, ... }]
// made.fit       one row per {at:T} mark            made.notes     anything unusual that happened
// made.text      the words without markup           made.spoken    the same with [word](/phonemes/) kept

// Writes out/harbour.wav and out/harbour.json. Third argument: the script as written (kept in the JSON).
// Last argument: extra fields for the JSON; `persona` (or `targets: "pace=..."`) is what check.ts scores against.
writeClip("out/harbour.wav", made, script, settings, { persona: "calm-narrator" });

const report = await verify(made.audio, SAMPLE_RATE, made.spoken, { voice: settings.voice, script, words: made.words, segments: made.segments, cues: made.cues, fit: made.fit });
// report.status  "pass" | "warn" | "fail"     report.checks    [{ name, status, detail }] (a check can also be "skipped")
// report.wer     share of words heard wrong   report.delivery  { f0_median_hz, f0_range_st, words_per_min, pause_mean_s, final_fall_st, ... }
const scored = score(report.delivery, TARGETS[persona.targets]);   // { met, of, rows }: the persona's targets, as check.ts prints them
```

## Audition a script

Use `Kokoro.load({ textOnly: true })` when only inspecting the text. A full engine can use the same
prepared script for a sample and final recording. Pass the same settings to each call.

```ts
import { readScript, produceScript } from "<skill>/scripts/lib/render.ts";
import { preflight, describePreflight } from "<skill>/scripts/lib/preflight.ts";

const cast = { Sam: "curious-host", Ada: { persona: "patient-teacher", speed: 0.96 } };
const options = { voice: "af_heart", cast, lexicon: { Novalume: "Nova Loom" } };
const source = "Sam: How does Novalume work?\nAda: Let's try an example.";
const prepared = await readScript(engine, source, options);
const { sample, report: scan } = preflight(engine, prepared);
console.log(describePreflight(scan).join("\n"));
const preview = await produceScript(engine, sample, options);
// After reviewing the sample, render the complete script with its original timeline.
const full = await produceScript(engine, prepared, options);
writeClip("out/talk.wav", full, source, options);
```

Word indices in `scan.ranges` and `scan.findings` are zero-based. A finding outside the selected excerpts
has no `sample_word`. `full.segments` records each speaker and `full.spoken` preserves pronunciation links
without the labels. Pass both the cast and segments to `verify` when checking a conversation.

## Modules

| Module | What it holds |
|---|---|
| `kokoro.ts` | `Kokoro.load`, `engine.synth(text, voice, speed)` for one raw call, `engine.phonemize`, voice specs and sliders |
| `render.ts` | `produce` (script to finished audio), `writeClip`, `scriptTokens` (every word with its phonemes, `ends` on the last of a sentence, as `say.ts --phonemes` lists them) |
| `direction.ts` | Cast, pronunciation sheet and pacing options |
| `preflight.ts` | `preflight` for sample selection and `describePreflight` for readable findings |
| `markup.ts` | `parse` for the `{...}` directives |
| `verify.ts` | `verify`, `compareText` (script against recognised text), `describeReport` |
| `prosody.ts` | `measure(audio, sampleRate, words)`: the delivery numbers; `pitchTrack` |
| `personas.ts` | `PERSONAS`, `TARGETS`, `parseTargets`, `score` |
| `master.ts` | `master`, `lufs`, `highpass`, `compress`, `limit` |
| `asr.ts` | `Recognizer.load()`, `transcribe(audio, sampleRate)` |
| `audio.ts` | `readWav`, `writeWav`, `resample`, `signalStats` |
| `preview.ts` | `previewPage(title, clips)`: the listening page as HTML; a clip is `{ title, about, src, duration, peaks: peaksOf(audio), words, cues, script? }`; `peaksOf` |
