// Word times as something a video editor or player can use.
//
//   node scripts/captions.ts out/intro.wav                  cue sheet: seconds, timecode, frame, name, word
//   node scripts/captions.ts out/intro.wav --find "desk lamp"   where a word or phrase is spoken, in the same columns
//   node scripts/captions.ts out/intro.wav --format vtt     WebVTT captions (--word-marks adds a timestamp to every word)
//   node scripts/captions.ts out/intro.wav --format srt     SubRip captions
//   node scripts/captions.ts out/intro.wav --format csv     the cue sheet, comma separated
//   node scripts/captions.ts out/intro.wav --format json    cues and every word
//
//   --fps 30      frame rate for timecodes and frame numbers (frame = seconds x fps, rounded; the first frame is 0)
//   --chars 42    longest caption line, counted in visible characters; a longer sentence is divided into even
//                 parts, at a comma where one is near
//   --out FILE    write there instead of printing
//
// Input is a WAV written by say.ts (or its .json). Times refer to that WAV: if you deliver MP3 or AAC, cut the
// video against the WAV, because lossy encoders add 25 to 50 ms at the start that some players do not remove.
import { readFileSync, writeFileSync } from "node:fs";
import type { TimedWord } from "./lib/audio.ts";
import { readArgs } from "./lib/cli.ts";
import type { Cue } from "./lib/render.ts";

const { values: args, positionals } = readArgs(import.meta.url, {
  allowPositionals: true,
  options: {
    format: { type: "string", default: "table" },
    fps: { type: "string", default: "30" },
    chars: { type: "string", default: "42" },
    find: { type: "string" },
    "word-marks": { type: "boolean" },
    out: { type: "string" },
  },
});

function fail(message: string): never {
  console.error(`captions.ts: ${message}`);
  process.exit(2);
}

/** Non-drop-frame HH:MM:SS:FF. */
function timecode(t: number, fps: number): string {
  const frames = Math.round(t * fps);
  const base = Math.round(fps);
  const seconds = Math.floor(frames / base);
  return [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60, frames % base].map((n) => String(n).padStart(2, "0")).join(":");
}

/** HH:MM:SS.mmm */
function stamp(t: number, separator = "."): string {
  const ms = Math.round(t * 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(ms / 3600000))}:${two(Math.floor((ms % 3600000) / 60000))}:${two(Math.floor((ms % 60000) / 1000))}${separator}${String(ms % 1000).padStart(3, "0")}`;
}

/** Words a caption line should not end on: the next word belongs with them. */
const LEADS_ON = new Set("a an the of to at in on for and or but with by from as into its his her their your our my".split(" "));

/**
 * Caption lines: one per sentence. A sentence longer than `chars` gets the fewest lines that fit, of lengths as
 * even as possible, with breaks drawn towards punctuation and away from words like "the".
 */
function lines(words: TimedWord[], chars: number): TimedWord[][] {
  const divide = (sentence: TimedWord[]): TimedWord[][] => {
    const n = sentence.length;
    const upTo = [0]; // visible characters before word i, counting one space after each word
    for (const word of sentence) upTo.push(upTo[upTo.length - 1] + word.w.length + 1);
    const width = (i: number, j: number) => upTo[j] - upTo[i] - 1;
    if (n < 2 || width(0, n) <= chars) return [sentence];
    const breakCost = (j: number) => {
      const last = sentence[j - 1].w;
      return (LEADS_ON.has(last.toLowerCase()) ? (chars / 6) ** 2 : 0) - (/[,;:\u2014\u2013]$/.test(last) ? (chars / 4) ** 2 : 0);
    };
    for (let count = Math.ceil(width(0, n) / chars); count < n; count++) {
      const ideal = width(0, n) / count;
      // best[k][j]: the least cost of setting the first j words on k lines; from[k][j]: where its last line starts
      const best = Array.from({ length: count + 1 }, () => new Float64Array(n + 1).fill(Infinity));
      const from = Array.from({ length: count + 1 }, () => new Int32Array(n + 1));
      best[0][0] = 0;
      for (let k = 1; k <= count; k++) {
        for (let j = k; j <= n; j++) {
          for (let i = k - 1; i < j; i++) {
            if (width(i, j) > chars && j - i > 1) continue; // only a single word may be longer than the limit
            const cost = best[k - 1][i] + (width(i, j) - ideal) ** 2 + (j < n ? breakCost(j) : 0);
            if (cost < best[k][j]) [best[k][j], from[k][j]] = [cost, i];
          }
        }
      }
      if (best[count][n] === Infinity) continue;
      const parts: TimedWord[][] = [];
      for (let k = count, j = n; k > 0; j = from[k][j], k--) parts.unshift(sentence.slice(from[k][j], j));
      return parts;
    }
    return sentence.map((word) => [word]);
  };
  const sentences: TimedWord[][] = [[]];
  for (const word of words) {
    sentences[sentences.length - 1].push(word);
    if (/[.!?]["')”’]*$/.test(word.w)) sentences.push([]);
  }
  return sentences.filter((sentence) => sentence.length).flatMap(divide);
}

try {
  if (positionals.length !== 1) fail("give one WAV written by say.ts, or its .json");
  const fps = Number(args.fps);
  if (!(fps > 0)) fail("--fps needs a positive number");
  const chars = Number(args.chars);
  if (!(chars >= 10)) fail("--chars needs a number, 10 or more");
  const sidecar = JSON.parse(readFileSync(positionals[0].replace(/\.wav$/, ".json"), "utf8")) as { words?: TimedWord[]; cues?: Cue[] };
  const words = sidecar.words ?? [];
  if (!words.length) fail("no word times in this file");
  const cues = (sidecar.cues ?? []).map((cue) => ({
    name: cue.name,
    word: cue.word === null ? "" : (words[cue.word]?.w ?? ""),
    seconds: cue.t,
    timecode: timecode(cue.t, fps),
    frame: Math.round(cue.t * fps),
    ...(cue.target === undefined ? {} : { target: cue.target }),
  }));

  let text: string;
  const footer = `${words.length} words, ${words[0].s.toFixed(2)} s to ${words[words.length - 1].e.toFixed(2)} s; frames at ${fps} fps, counted from 0`;
  if (args.find !== undefined) {
    const plain = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
    const wanted = args.find.split(/\s+/).map(plain).filter(Boolean);
    if (!wanted.length) fail("--find needs a word or a phrase");
    const rows: string[] = [];
    for (let i = 0; i + wanted.length <= words.length; i++) {
      if (!wanted.every((word, k) => plain(words[i + k].w) === word)) continue;
      const start = words[i].s;
      rows.push(`${start.toFixed(3).padStart(8)} s  ${timecode(start, fps)}  frame ${String(Math.round(start * fps)).padStart(5)}  ${words.slice(i, i + wanted.length).map((w) => w.w).join(" ")}   (ends ${words[i + wanted.length - 1].e.toFixed(3)} s)`);
    }
    if (!rows.length) fail(`"${args.find}" is not spoken in this clip`);
    text = [...rows, "", footer].join("\n");
  } else if (args.format === "table") {
    const rows = cues.map((c) => {
      const miss = c.target === undefined ? "" : `   target ${c.target} s (${c.seconds >= c.target ? "+" : ""}${Math.round((c.seconds - c.target) * 1000)} ms)`;
      return `${c.seconds.toFixed(3).padStart(8)} s  ${c.timecode}  frame ${String(c.frame).padStart(5)}  ${c.name.padEnd(22)} ${c.word}${miss}`;
    });
    if (!rows.length) rows.push('no cues in this clip: --find "WORDS" shows where something is spoken; {cue:NAME} in the script names a word');
    text = [...rows, "", footer].join("\n");
  } else if (args.format === "csv") {
    const quote = (v: unknown) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
    text = ["name,word,seconds,timecode,frame,target", ...cues.map((c) => [c.name, c.word, c.seconds, c.timecode, c.frame, c.target ?? ""].map(quote).join(","))].join("\n");
  } else if (args.format === "json") {
    text = JSON.stringify({ fps, cues, words: words.map((w) => ({ word: w.w, start: w.s, end: w.e })) }, null, 1);
  } else if (args.format === "vtt") {
    text = ["WEBVTT", "", ...lines(words, chars).flatMap((line) => [`${stamp(line[0].s)} --> ${stamp(line[line.length - 1].e)}`, line.map((w, i) => (i && args["word-marks"] ? `<${stamp(w.s)}>` : "") + w.w).join(" "), ""])].join("\n");
  } else if (args.format === "srt") {
    text = lines(words, chars).flatMap((line, n) => [String(n + 1), `${stamp(line[0].s, ",")} --> ${stamp(line[line.length - 1].e, ",")}`, line.map((w) => w.w).join(" "), ""]).join("\n");
  } else fail(`unknown --format "${args.format}": table, csv, json, vtt or srt`);

  if (args.out) {
    writeFileSync(args.out, text + "\n");
    console.log(`${args.out}: ${args.find !== undefined ? `"${args.find}"` : args.format === "vtt" || args.format === "srt" ? `${lines(words, chars).length} caption lines` : `${cues.length} cues`}`);
  } else console.log(text);
} catch (error) {
  fail((error as Error).message);
}
