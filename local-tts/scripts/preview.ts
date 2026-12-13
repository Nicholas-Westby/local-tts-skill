// A page for listening: each clip's waveform and words, with the current word highlighted as it plays.
//
//   node scripts/preview.ts out/intro.wav                        writes out/intro.html
//   node scripts/preview.ts out/a.wav out/b.wav --out out/compare.html --title "Two takes"
//
// The audio is embedded, so the page is one file that works offline. Word times and cues come from the .json
// that say.ts wrote next to each WAV; a WAV without one still gets its waveform.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { readWav } from "./lib/audio.ts";
import { readArgs } from "./lib/cli.ts";
import { type PreviewClip, peaksOf, previewPage } from "./lib/preview.ts";

const { values: args, positionals } = readArgs(import.meta.url, { allowPositionals: true, options: { out: { type: "string" }, title: { type: "string" } } });

try {
  if (!positionals.length) throw new Error("give one or more WAV files");
  const clips: PreviewClip[] = positionals.map((wav) => {
    const { audio, sampleRate } = readWav(wav);
    const sidecarPath = wav.replace(/\.wav$/, ".json");
    const sidecar = existsSync(sidecarPath) ? JSON.parse(readFileSync(sidecarPath, "utf8")) : {};
    const duration = audio.length / sampleRate;
    return {
      title: basename(wav),
      about: [sidecar.persona, sidecar.cast ? Object.keys(sidecar.cast).join(" & ") : sidecar.voice && `voice ${sidecar.voice}`, `${duration.toFixed(1)} s`].filter(Boolean).join(" · "),
      src: `data:audio/wav;base64,${readFileSync(wav).toString("base64")}`,
      duration,
      peaks: peaksOf(audio),
      words: sidecar.words ?? [],
      segments: sidecar.segments,
      cues: sidecar.cues ?? [],
      script: sidecar.script,
    };
  });
  const out = args.out ?? positionals[0].replace(/\.wav$/, ".html");
  writeFileSync(out, previewPage(args.title ?? (clips.length === 1 ? clips[0].title : `${clips.length} clips`), clips));
  console.log(`${out}: open it in a browser to listen (${clips.length} clip${clips.length > 1 ? "s" : ""}, audio embedded)`);
} catch (error) {
  console.error(`preview.ts: ${(error as Error).message}`);
  process.exit(2);
}
