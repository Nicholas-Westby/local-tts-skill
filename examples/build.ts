// Renders the example scripts in this folder and rebuilds the demo page in docs/ (served by GitHub Pages).
// A take is kept only if it passes check.ts: every word recognised, word times on the sound, levels right and,
// for a persona, every delivery target met. Nothing here can hear; the page is where a person listens.
// Needs the models (node local-tts/scripts/setup.ts) and ffmpeg for the MP3s (FFMPEG=/path/to/ffmpeg if not on PATH).
//
//   node examples/build.ts                 render the examples that have no kept take yet, then rebuild docs/
//   node examples/build.ts NAME [NAME]     render these again
//   node examples/build.ts --takes 6       renders to try per example before giving up (default 4)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { readWav } from "../local-tts/scripts/lib/audio.ts";
import { type PreviewClip, peaksOf, previewPage } from "../local-tts/scripts/lib/preview.ts";

const REPO = "https://github.com/Nicholas-Westby/local-tts-skill";
const here = fileURLToPath(new URL(".", import.meta.url));
const scripts = fileURLToPath(new URL("../local-tts/scripts/", import.meta.url));
const takes = fileURLToPath(new URL("../out/examples/", import.meta.url));
const docs = fileURLToPath(new URL("../docs/", import.meta.url));

/** `options` are passed to say.ts; `note` is what the clip shows off. */
const EXAMPLES: { name: string; title: string; options: string[]; note: string }[] = [
  { name: "patient-teacher", title: "Patient teacher", options: ["--persona", "patient-teacher"], note: "a lesson on caching with time to think after questions" },
  { name: "curious-host", title: "Curious host", options: ["--persona", "curious-host"], note: "an interviewer following a surprising idea" },
  { name: "documentary-guide", title: "Documentary guide", options: ["--persona", "documentary-guide"], note: "a British guide following the salmon run" },
  { name: "conversation", title: "A conversation about keys", options: ["--cast", "Sam=curious-host,Ada=patient-teacher"], note: "two speakers with their own pace and delivery" },
  { name: "excited-explainer", title: "Excited explainer", options: ["--persona", "excited-explainer"], note: "an excited man giving an overview of something technical" },
  { name: "confident-presenter", title: "Confident presenter", options: ["--persona", "confident-presenter"], note: "a confident woman introducing a product" },
  { name: "calm-narrator", title: "Calm narrator", options: ["--persona", "calm-narrator"], note: "a calm narrator setting a scene" },
  { name: "warm-storyteller", title: "Warm storyteller", options: ["--persona", "warm-storyteller"], note: "a bedtime story" },
  { name: "brisk-announcer", title: "Brisk announcer", options: ["--persona", "brisk-announcer"], note: "a service update, read briskly" },
  { name: "timed-to-video", title: "Narration timed to video", options: ["--voice", "bf_emma"], note: "each passage starts where its {at:T} mark says; the lines on the waveform are those moments" },
  { name: "two-voices", title: "Two voices in one clip", options: ["--voice", "af_heart"], note: "{voice:NAME} changes speaker inside a script" },
];

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: { takes: { type: "string", default: "4" } } });
const unknown = positionals.filter((name) => !EXAMPLES.some((e) => e.name === name));
if (unknown.length) {
  console.error(`no such example: ${unknown.join(", ")} (there are: ${EXAMPLES.map((e) => e.name).join(", ")})`);
  process.exit(2);
}
mkdirSync(takes, { recursive: true });
mkdirSync(join(docs, "audio"), { recursive: true });

const node = (script: string, ...rest: string[]) => spawnSync("node", [join(scripts, script), ...rest], { encoding: "utf8" });

for (const example of EXAMPLES) {
  const wav = join(takes, `${example.name}.wav`);
  if (existsSync(wav) && !positionals.includes(example.name)) continue;
  let kept = false;
  for (let take = 1; take <= Number(args.takes) && !kept; take++) {
    const draft = join(takes, `${example.name}.draft.wav`);
    const said = node("say.ts", "--script", join(here, `${example.name}.txt`), ...example.options, "--out", draft);
    if (said.status !== 0) throw new Error(`say.ts failed on ${example.name}: ${said.stderr}`);
    const reportPath = join(takes, `${example.name}.draft.report.json`);
    const checked = node("check.ts", draft, "--json", reportPath);
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    kept = report.status === "pass" && report.wer === 0 && (!report.targets || report.targets.met === report.targets.of);
    console.log(`${example.name}, take ${take}: ${kept ? "kept" : "rejected"}${report.targets ? ` (${report.targets.met} of ${report.targets.of} targets)` : ""}`);
    if (!kept) console.log(checked.stdout.replace(/^/gm, "    "));
    else for (const ext of ["wav", "json", "report.json"]) renameSync(join(takes, `${example.name}.draft.${ext}`), join(takes, `${example.name}.${ext}`));
  }
  if (!kept) console.log(`${example.name}: no take passed; its place on the page is unchanged`);
}

const clips: PreviewClip[] = [];
for (const example of EXAMPLES) {
  const wav = join(takes, `${example.name}.wav`);
  if (!existsSync(wav)) continue;
  const mp3 = join(docs, "audio", `${example.name}.mp3`);
  if (!existsSync(mp3) || statSync(mp3).mtimeMs < statSync(wav).mtimeMs) {
    const encoded = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-y", "-loglevel", "error", "-i", wav, "-ac", "1", "-b:a", "48k", mp3], { encoding: "utf8" });
    if (encoded.error || encoded.status !== 0) throw new Error(`could not encode ${mp3}: ${encoded.error?.message ?? encoded.stderr} (is ffmpeg installed? FFMPEG=/path/to/ffmpeg points to one)`);
  }
  const { audio, sampleRate } = readWav(wav);
  const sidecar = JSON.parse(readFileSync(join(takes, `${example.name}.json`), "utf8"));
  const { delivery, targets } = JSON.parse(readFileSync(join(takes, `${example.name}.report.json`), "utf8"));
  const misses: number[] = (sidecar.fit ?? []).filter((row: { target_s: number | null }) => row.target_s !== null).map((row: { miss_ms: number }) => Math.abs(row.miss_ms));
  const measured = targets
    ? `measured: ${Math.round(delivery.words_per_min)} words a minute, pitch ${Math.round(delivery.f0_median_hz)} Hz, pitch range ${delivery.f0_range_st.toFixed(1)} semitones`
    : misses.length
      ? `${misses.length} marks, each hit within ${Math.max(1, Math.ceil(Math.max(...misses)))} ms`
      : "";
  clips.push({
    title: example.title,
    about: [example.note, `say.ts ${example.options.join(" ")}`, `${(audio.length / sampleRate).toFixed(1)} s`, measured].filter(Boolean).join(" · "),
    src: `audio/${example.name}.mp3`,
    duration: audio.length / sampleRate,
    peaks: peaksOf(audio),
    words: sidecar.words,
    segments: sidecar.segments,
    cues: sidecar.cues,
    script: sidecar.script,
  });
}

const intro = `<p>Speech made on a CPU, with no GPU, by <a href="${REPO}">local-tts</a>, a skill for Claude: free, offline, no API key.
One command turns a script into audio plus the time of every word, which is what moves the highlight below.
Click a word or the waveform to jump there.</p>
<p>The clips were chosen by measurement, not by ear. Each passed the skill's own checks: a speech recogniser heard
every word, word times sit on the sound, loudness is on target, and where a persona is named its pace, pitch and
intonation targets are met. The assistant that made them cannot hear, so judge the voices for yourself.</p>
<p>The speech model and every voice are <a href="https://huggingface.co/hexgrad/Kokoro-82M">Kokoro-82M</a>, by
hexgrad (Apache-2.0). The skill is MIT-licensed; its <a href="${REPO}#licence-and-credits">README</a> credits
the rest of what it is built on.</p>`;
writeFileSync(join(docs, "index.html"), previewPage("local-tts: text to speech on your own machine", clips, intro));
writeFileSync(join(docs, ".nojekyll"), "");
console.log(`${join(docs, "index.html")}: ${clips.length} clips`);
