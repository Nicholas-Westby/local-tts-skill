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
//   --chars 42    longest caption line, counted in visible characters; a longer sentence is divided into parts
//                 of about even length, at a comma or where a clause or a phrase starts ("| and order", "| at
//                 the desk") where one is near, and between words that belong together ("the | lift",
//                 "Dr. | Lee", "4 | p.m.") only where nothing else fits
//   --out FILE    write there instead of printing
//   --no-speakers omit speaker names in SRT, WebVTT and JSON (turns still start new captions)
//
// Input is a WAV written by say.ts (or its .json). Times refer to that WAV: if you deliver MP3 or AAC, cut the
// video against the WAV, because lossy encoders add 25 to 50 ms at the start that some players do not remove.
import { readFileSync, writeFileSync } from "node:fs";
import type { TimedWord } from "./lib/audio.ts";
import { readArgs } from "./lib/cli.ts";
import type { Cue } from "./lib/render.ts";

const { values: args, positionals } = readArgs(import.meta.url, {
  allowPositionals: true,
  allowNegative: true,
  options: {
    format: { type: "string", default: "table" },
    fps: { type: "string", default: "30" },
    chars: { type: "string", default: "42" },
    find: { type: "string" },
    "word-marks": { type: "boolean" },
    speakers: { type: "boolean", default: true },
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
const LEADS_ON = new Set(("a an the of to at in on for and or but with by from as into its his her their your our my this that these those " +
  "than since until about under between during near per if when where while which who how what why whether because so e.g. i.e. vs vs. " +
  "i he she we they will would can could should may might must not has have had is are was were am be been do does did " +
  "every each any some no all both many most few several another such").split(" "));
/** Before these a short subject stays: "it | was", "you | have". */
const AUXILIARY = new Set("is are was were am has have had will would can could should may might must do does did".split(" "));
/** Words a caption line starts well on: a clause begins there, or (a weaker pull) a phrase or what is said of the subject. */
const CLAUSE = new Set("and or but so because if when where while which who how what why whether since until although though unless".split(" "));
const PHRASE = new Set("at in on for with by from into under between during before after".split(" "));
const BE = new Set("is are was were be been being am".split(" "));
const SAID_OF = new Set("is are was were has have had".split(" "));
const SUBJECT = new Set("it you there".split(" ")); // "it | is" stays together
/** After these the preposition belongs to them: "go | by", "comes | from", "just | under" (and "darting | from"). */
const TIED = new Set("go goes went gone come comes came get gets got just right back up down out off away over".split(" "));

/**
 * Caption lines: one per sentence. A sentence longer than `chars` gets the fewest lines that fit, of lengths as
 * even as possible, with breaks drawn towards punctuation and away from words like "the". `starts`: the words
 * say.ts began a sentence at, which a heading or a list item does without a full stop before it. `ends`: the
 * words it ended one at, which "Dr." and "a.m." do not; a file from an older version has none, and marks decide.
 * `paused`: words after a {break} or a short pause inside a sentence, where a line break is welcome.
 */
function lines(words: TimedWord[], widthLimit: number, starts: Set<number>, ends: Set<number> | null, paused: Set<TimedWord>, speakers: Map<TimedWord, string>): TimedWord[][] {
  const divide = (sentence: TimedWord[]): TimedWord[][] => {
    const speaker = speakers.get(sentence[0]);
    const chars = args.format === "srt" && speaker ? Math.max(1, widthLimit - speaker.length - 2) : widthLimit;
    const n = sentence.length;
    const upTo = [0]; // visible characters before word i, counting one space after each word
    for (const word of sentence) upTo.push(upTo[upTo.length - 1] + word.w.length + 1);
    const width = (i: number, j: number) => upTo[j] - upTo[i] - 1;
    if (n < 2 || width(0, n) <= chars) return [sentence];
    // Words that belong together: after a word that leads on, a possessive ("ship's | log") or a bare number
    // ("4 | p.m."), and inside a name or after a title or an abbreviated month ("Niamh | Achterberg", "Dr. | Lee",
    // "Dec. | 2").
    const bound = (j: number) => {
      const [last, next] = [sentence[j - 1].w, sentence[j].w];
      const name = /^\p{Lu}/u.test(last) && /[\p{L}\p{N}]\.?$/u.test(last) && /^[\p{Lu}\d]/u.test(next);
      const owner = /['’]s$/.test(last) && !LEADS_ON.has(next.toLowerCase()); // not "at St. Mary's | on Sunday"
      const [low, before] = [last.toLowerCase(), sentence[j - 2]?.w.toLowerCase()];
      // "it'll | be", "it | was"; "at most" and "at least" are whole, and "most" leads nowhere there
      const short = /['’](?:ll|ve|re|m|d)$/.test(low) || (SUBJECT.has(low) && AUXILIARY.has(next.toLowerCase()));
      const leads = LEADS_ON.has(low) && !(low === "most" && before === "at");
      return leads || short || owner || /^[$£€]?\d(?:[\d,.:]*\d)?$/.test(last) || name;
    };
    // A break is drawn to a comma, less to the start of a clause ("| and order the roast pork", most of all after
    // a comma) and least to the start of a phrase ("| at the team meeting"; "is | in the folder" and "holding | on
    // with" are not one) or of what is said of the subject ("The biggest factor | is your payment history").
    const drawn = (j: number) => {
      const [last, next, after] = [sentence[j - 1].w, sentence[j].w, sentence[j + 1]?.w ?? ""].map((w) => w.toLowerCase());
      const comma = /[,;:\u2014\u2013]$/.test(last) || paused.has(sentence[j]) ? (chars / 3) ** 2 : 0;
      if (CLAUSE.has(next)) return comma + (chars / 6) ** 2;
      const phrase = PHRASE.has(next) && !BE.has(last) && !TIED.has(last) && !last.endsWith("ing") && !PHRASE.has(after) && !CLAUSE.has(after);
      return comma || (phrase || (SAID_OF.has(next) && !SUBJECT.has(last)) ? (chars / 7) ** 2 : 0);
    };
    const breakCost = (j: number) => (bound(j) ? (chars / 2) ** 2 : 0) - drawn(j);
    /** The sentence on `count` lines of the most even length, or null where it does not fit. */
    const solve = (count: number): TimedWord[][] | null => {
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
      if (best[count][n] === Infinity) return null;
      const parts: TimedWord[][] = [];
      for (let k = count, j = n; k > 0; j = from[k][j], k--) parts.unshift(sentence.slice(from[k][j], j));
      return parts;
    };
    const split = (parts: TimedWord[][]) => parts.slice(0, -1).reduce(([sum, at], part) => [sum + +bound(at + part.length), at + part.length], [0, 0])[0];
    for (let count = Math.ceil(width(0, n) / chars); count < n; count++) {
      const parts = solve(count);
      if (!parts) continue;
      // one line more, where that keeps together what the fewest lines would split
      const more = split(parts) ? solve(count + 1) : null;
      return more && split(more) < split(parts) ? more : parts;
    }
    return sentence.map((word) => [word]);
  };
  const sentences: TimedWord[][] = [[]];
  words.forEach((word, i) => {
    if (starts.has(i)) sentences.push([]);
    sentences[sentences.length - 1].push(word);
    if (ends ? ends.has(i) : /[.!?]["')”’]*$/.test(word.w)) sentences.push([]);
  });
  return sentences.filter((sentence) => sentence.length).flatMap(divide);
}

try {
  if (positionals.length !== 1) fail("give one WAV written by say.ts, or its .json");
  const fps = Number(args.fps);
  if (!(fps > 0)) fail("--fps needs a positive number");
  const chars = Number(args.chars);
  if (!(chars >= 10)) fail("--chars needs a number, 10 or more");
  const sidecar = JSON.parse(readFileSync(positionals[0].replace(/\.wav$/, ".json"), "utf8")) as { words?: TimedWord[]; cues?: Cue[]; segments?: { first_word: number; n_words: number; speaker?: string }[]; sentence_ends?: number[] };
  const words = sidecar.words ?? [];
  if (!words.length) fail("no word times in this file");
  const ends = sidecar.sentence_ends ? new Set(sidecar.sentence_ends) : null;
  // A caption starts where say.ts began a segment, except at a {break} or a pause under 0.7 s inside a sentence:
  // the sentence stays one caption there, and a line break is drawn to the pause.
  const begun = (sidecar.segments ?? []).map((segment) => segment.first_word);
  const inside = (i: number) => ends !== null && i > 0 && !ends.has(i - 1) && words[i].s - words[i - 1].e < 0.7;
  const starts = new Set(begun.filter((i) => !inside(i)));
  const paused = new Set(begun.filter(inside).map((i) => words[i]));
  const speakers = new Map<TimedWord, string>();
  for (const [i, segment] of (sidecar.segments ?? []).entries()) {
    if (segment.speaker !== sidecar.segments![i - 1]?.speaker) starts.add(segment.first_word);
    if (!segment.speaker || !args.speakers) continue;
    for (const word of words.slice(segment.first_word, segment.first_word + segment.n_words)) speakers.set(word, segment.speaker);
  }
  const captions = ["srt", "vtt"].includes(args.format) ? lines(words, chars, starts, ends, paused, speakers) : [];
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
    text = JSON.stringify({ fps, cues, words: words.map((w) => ({ word: w.w, start: w.s, end: w.e, speaker: speakers.get(w) })) }, null, 1);
  } else if (args.format === "vtt") {
    const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    text = ["WEBVTT", "", ...captions.flatMap((line) => {
      const speaker = speakers.get(line[0]);
      const said = line.map((w, i) => (i && args["word-marks"] ? `<${stamp(w.s)}>` : "") + escape(w.w)).join(" ");
      return [`${stamp(line[0].s)} --> ${stamp(line[line.length - 1].e)}`, speaker ? `<v ${escape(speaker)}>${said}</v>` : said, ""];
    })].join("\n");
  } else if (args.format === "srt") {
    text = captions.flatMap((line, n) => {
      const speaker = speakers.get(line[0]);
      return [String(n + 1), `${stamp(line[0].s, ",")} --> ${stamp(line[line.length - 1].e, ",")}`, (speaker ? speaker + ": " : "") + line.map((w) => w.w).join(" "), ""];
    }).join("\n");
  } else fail(`unknown --format "${args.format}": table, csv, json, vtt or srt`);

  if (args.out) {
    writeFileSync(args.out, text + "\n");
    console.log(`${args.out}: ${args.find !== undefined ? `"${args.find}"` : args.format === "vtt" || args.format === "srt" ? `${captions.length} captions` : `${cues.length} cues`}`);
  } else console.log(text);
} catch (error) {
  fail((error as Error).message);
}
