// Direction markup for narration scripts: plain text plus directives in curly braces.
//
//   {pause:0.4}    0.4 s of silence here, exact to the sample
//   {cue:NAME}     name the next spoken word as a sync point; its time is reported
//   {at:12.5}      the next spoken word must start 12.5 s into the audio (fit narration to an existing edit)
//   {emph}         lift the level of the next spoken word
//   {speed:1.1}    speaking-rate multiplier from here on
//   {voice:SPEC}   switch voice from here on
//   {break}        start a new segment without changing anything
//
// pause, at, speed, voice and break start a new segment. Segment boundaries are known to the sample.
// `[word](/phonemes/)` forces a pronunciation and passes through untouched.
//
// Lines: a blank line ends a paragraph and starts a new segment. A single line break is the wrapping of a
// paragraph, and ignored, unless the line cannot be that: a line without punctuation at its end before a
// line that starts with a capital or a digit, when it is short (a heading) or when most lines of its
// paragraph stop where the next word still had room (a list without bullets; there a line may end with a
// full stop as well), or a line before a list item.
// Such a line is a segment of its own that ends a line: the engine reads it as a sentence, and a pause follows.

import type { G2PToken } from "./g2p.ts";
const DIRECTIVE = /\{(cue|emph|pause|speed|voice|speaker|break|at)(?::([^{}]*))?\}/g;
const LINK = /\[([^\]]+)\]\(([^)]*)\)/g;
const BULLET = /^[-*•–—]\s+/;
const NUMBERED = /^\(?\d{1,3}[.)]\s+/;
const LINE_END_MARK = /[.!?…,;:—–-]["'”’)\]]*$/;
const SHORT_LINE = 40; // characters: a wrapped paragraph's lines are longer, except its last
/** Emphasis marks travel with the cues under this reserved name. */
export const EMPH = "__emph";

export interface Segment {
  text: string;
  speed?: number;
  voice?: string;
  speaker?: string;
  /** An automatic beat after this line. An explicit pause always wins. */
  gapAfter?: number;
  /** The script's reading, frozen before pace changes or sampling can remove context. */
  tokens?: G2PToken[];
  /** Seconds of silence asked for before this segment. */
  pauseBefore: number;
  explicitPause?: boolean;
  /** [name, index of the word within this segment] */
  cues: [string, number][];
  /** Target start time of this segment's first word, from {at:T}. */
  at?: number;
  /** The segment ends where a line ("line") or a paragraph ("paragraph") of the script ends. */
  ends?: "line" | "paragraph";
}

export interface Script {
  segments: Segment[];
  /** Silence asked for after the last segment. */
  pauseAfter: number;
  /** Cues placed after the last word. */
  endCues: string[];
}

/** '[Kokoro](/kˈOkəɹO/) speaks' -> 'Kokoro speaks' */
export const displayText = (text: string): string => text.replace(LINK, "$1");

/** Whitespace-separated words; a link such as [New York](/x/) counts as one. */
export function splitWords(text: string): string[] {
  return text
    .replace(LINK, (link) => link.replace(/\s/g, "\uE000"))
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.replaceAll("\uE000", " "));
}

export const plainText = (script: Script): string => script.segments.map((s) => s.text.replaceAll("\n", " ")).join(" ");

/**
 * The script with its line breaks reduced to the ones that mean something: "\n\n" between paragraphs, "\n"
 * after a line that stands by itself (a heading, a list item), a space where a paragraph was merely wrapped.
 * Bullets are dropped: they are not words.
 */
export function readLines(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim());
  const words = lines.map((line) => line.replace(DIRECTIVE, "").trim());
  const shown = words.map(displayText); // a link is as long as the word it shows
  const spoken = lines.map((_, i) => i).filter((i) => words[i]);
  // Wrapped lines are full: the next line's first word had no room. Where most lines of a paragraph leave such
  // room, they were ended on purpose (a list without bullets, an address, a verse).
  const ragged = new Set<number>();
  let block: number[] = [];
  const close = () => {
    const room = (text: string[]) => {
      const widest = Math.max(...block.map((i) => text[i].length));
      return block.slice(0, -1).map((i, k) => text[i].length + 1 + text[block[k + 1]].split(/\s+/)[0].length <= widest);
    };
    if (block.length > 1) {
      const [typed, seen] = [room(words), room(shown)];
      if (typed.filter((fits, k) => fits && seen[k]).length > (block.length - 1) / 2) for (const i of block) ragged.add(i);
    }
    block = [];
  };
  lines.forEach((line, i) => (line ? words[i] && block.push(i) : close()));
  close();
  // A line that starts like a list item is one if the next line starts the same way, or if the line before it
  // is an item or has ended: "fine\n- or so he thought" is a wrapped sentence.
  const marker = (i: number | undefined) => (i === undefined ? undefined : BULLET.test(words[i]) ? "bullet" : NUMBERED.test(words[i]) ? "number" : undefined);
  const item = new Set<number>();
  spoken.forEach((i, k) => {
    if (!marker(i)) return;
    const previous = spoken[k - 1];
    if (previous === undefined || item.has(previous) || previous < i - 1 || LINE_END_MARK.test(words[previous]) || marker(spoken[k + 1]) === marker(i)) item.add(i);
  });
  let out = "";
  let previous: number | undefined; // the last line that had words on it
  for (const [i, line] of lines.entries()) {
    if (!line) continue;
    if (!words[i]) {
      out += (out ? " " : "") + line; // only directives: they keep their place
      continue;
    }
    if (previous === undefined) out += out ? " " : "";
    else if (lines.slice(previous + 1, i).some((between) => !between)) out += "\n\n";
    else {
      const alone = shown[previous].length < SHORT_LINE || ragged.has(previous);
      // In a list a full stop ends the item too, also the one of "8:30 a.m."; a comma leaves the lines one sentence.
      const open = !LINE_END_MARK.test(shown[previous]) || (ragged.has(previous) && /[.!?…]["'”’)\]]*$/.test(shown[previous]));
      const heading = open && alone && /^["'“‘(\[]*[\p{Lu}\p{N}]/u.test(shown[i]);
      out += item.has(i) || heading ? "\n" : " ";
    }
    out += item.has(i) ? line.replace(BULLET, "") : line;
    previous = i;
  }
  return out;
}

function number(kind: string, arg: string): number {
  const value = Number(arg);
  if (arg === "" || !Number.isFinite(value)) throw new Error(`{${kind}:${arg}} needs a number, for example {${kind}:0.5}`);
  if (value < 0 || (kind === "speed" && value === 0)) throw new Error(`invalid {${kind}:${arg}}`);
  return value;
}

/** Parse a script into segments. */
export function parse(source: string): Script {
  const segments: Segment[] = [];
  let speed: number | undefined;
  let voice: string | undefined;
  let speaker: string | undefined;
  let pendingPause = 0;
  let explicitPause = false;
  let pendingAt: number | undefined;
  const pendingCues: string[] = []; // waiting for the next spoken word
  let buffer: string[] = [];
  let cues: [string, number][] = [];

  const wordCount = () => splitWords(buffer.join(" ")).length;
  const addText = (chunk: string) => {
    if (!chunk.trim()) return;
    for (const name of pendingCues.splice(0)) cues.push([name, wordCount()]);
    buffer.push(chunk);
  };
  const flush = (ends?: "paragraph" | "line") => {
    const joined = buffer.join(" ").replace(/[ \t]*\n[ \t]*/g, "\n").replace(/[ \t]+/g, " ");
    const text = joined.trim();
    if (text) {
      const n = splitWords(text).length;
      // a cue placed after the last word of a segment belongs to the next segment's first word
      pendingCues.push(...cues.filter(([, i]) => i >= n).map(([name]) => name));
      segments.push({ text, speed, voice, speaker, pauseBefore: pendingPause, explicitPause, cues: cues.filter(([, i]) => i < n), at: pendingAt, ends: ends ?? (/\n\s*$/.test(joined) ? "line" : undefined) });
      pendingPause = 0;
      explicitPause = false;
      pendingAt = undefined;
    } else {
      pendingCues.push(...cues.map(([name]) => name));
      if (ends && segments.length && !(ends === "line" && segments[segments.length - 1].ends)) segments[segments.length - 1].ends = ends;
    }
    buffer = [];
    cues = [];
  };
  /** Text between two directives; a blank line in it ends a paragraph, a kept line break ends a line, and each ends a segment. */
  const addParagraphs = (text: string) => {
    text.split("\n\n").forEach((paragraph, k) => {
      if (k > 0) flush("paragraph");
      paragraph.split("\n").forEach((line, l) => {
        if (l > 0) flush("line");
        addText(line);
      });
    });
  };

  source = readLines(source);
  let position = 0;
  for (const match of source.matchAll(DIRECTIVE)) {
    addParagraphs(source.slice(position, match.index));
    position = match.index + match[0].length;
    const kind = match[1];
    const arg = (match[2] ?? "").trim();
    if (kind === "cue") {
      if (!arg) throw new Error("{cue} needs a name, for example {cue:intro}");
      cues.push([arg, wordCount()]);
    } else if (kind === "emph") {
      cues.push([EMPH, wordCount()]);
    } else {
      flush();
      if (kind === "pause") {
        pendingPause += number(kind, arg);
        explicitPause = true;
      } else if (kind === "speaker") {
        if (!arg) throw new Error("{speaker} needs a name from the cast");
        speaker = arg;
        speed = voice = undefined; // overrides are local to this turn
      } else if (kind === "speed") speed = arg ? number(kind, arg) : undefined;
      else if (kind === "voice") voice = arg || undefined;
      else if (kind === "at") pendingAt = number(kind, arg);
    }
  }
  addParagraphs(source.slice(position));
  flush();
  const stray = /\{[a-z]+(?::[^{}]*)?\}/i.exec(segments.map((s) => s.text).join(" "));
  if (stray) throw new Error(`unknown directive ${stray[0]} (known: pause, cue, at, emph, speed, voice, break)`);

  return { segments, pauseAfter: pendingPause, endCues: [...pendingCues] };
}

/**
 * Every sentence becomes a segment of its own, for a voice that pauses between sentences. `endsSentence` says
 * whether a word (by segment and index in it) ends one: the engine knows, a full stop does not ("Dr. Lee",
 * "Dec. 2"). Before a small letter nothing is cut: '"Who's there?" said a voice.' is one. A line that stands
 * by itself is a sentence too.
 */
export function splitSentences(script: Script, endsSentence: (segment: number, word: number) => boolean): Script {
  const segments = script.segments.flatMap((segment, s) => {
    const parts: [string, Segment["ends"]][] = [];
    let word = 0;
    segment.text.split("\n").forEach((line, l, lines) => {
      const words = splitWords(line);
      let from = 0;
      words.forEach((_, k) => {
        const last = k === words.length - 1;
        if (last || (endsSentence(s, word) && !/^["'“‘(\[]*\p{Ll}/u.test(words[k + 1]))) {
          parts.push([words.slice(from, k + 1).join(" "), !last ? undefined : l < lines.length - 1 ? "line" : segment.ends]);
          from = k + 1;
        }
        word++;
      });
    });
    let offset = 0;
    return parts.map(([text, ends], k) => {
      const n = splitWords(text).length;
      const own = segment.cues.filter(([, i]) => i >= offset && i < offset + n).map(([name, i]): [string, number] => [name, i - offset]);
      offset += n;
      return { ...segment, text, pauseBefore: k === 0 ? segment.pauseBefore : 0, explicitPause: k === 0 && segment.explicitPause, cues: own, at: k === 0 ? segment.at : undefined, ends };
    });
  });
  return { ...script, segments };
}
