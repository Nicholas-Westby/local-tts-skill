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

const DIRECTIVE = /\{(cue|emph|pause|speed|voice|break|at)(?::([^{}]*))?\}/g;
const SENTENCE_END = /(?<=[.!?…])["')\]]*\s+(?=["'(\[]*[A-Z0-9])/;
const LINK = /\[([^\]]+)\]\(([^)]*)\)/g;
/** Emphasis marks travel with the cues under this reserved name. */
export const EMPH = "__emph";

export interface Segment {
  text: string;
  speed?: number;
  voice?: string;
  /** Seconds of silence asked for before this segment. */
  pauseBefore: number;
  /** [name, index of the word within this segment] */
  cues: [string, number][];
  /** Target start time of this segment's first word, from {at:T}. */
  at?: number;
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
    .replace(LINK, (_, shown: string) => shown.replaceAll(" ", " "))
    .split(/\s+/)
    .filter(Boolean);
}

export const plainText = (script: Script): string => script.segments.map((s) => s.text).join(" ");

function number(kind: string, arg: string): number {
  const value = Number(arg);
  if (arg === "" || !Number.isFinite(value)) throw new Error(`{${kind}:${arg}} needs a number, for example {${kind}:0.5}`);
  return value;
}

/** Parse a script into segments. With `splitSentences`, every sentence becomes its own segment. */
export function parse(source: string, splitSentences = false): Script {
  let segments: Segment[] = [];
  let speed: number | undefined;
  let voice: string | undefined;
  let pendingPause = 0;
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
  const flush = () => {
    const text = buffer.join(" ").split(/\s+/).filter(Boolean).join(" ");
    if (text) {
      const n = splitWords(text).length;
      // a cue placed after the last word of a segment belongs to the next segment's first word
      pendingCues.push(...cues.filter(([, i]) => i >= n).map(([name]) => name));
      segments.push({ text, speed, voice, pauseBefore: pendingPause, cues: cues.filter(([, i]) => i < n), at: pendingAt });
      pendingPause = 0;
      pendingAt = undefined;
    } else {
      pendingCues.push(...cues.map(([name]) => name));
    }
    buffer = [];
    cues = [];
  };

  let position = 0;
  for (const match of source.matchAll(DIRECTIVE)) {
    addText(source.slice(position, match.index));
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
      if (kind === "pause") pendingPause += number(kind, arg);
      else if (kind === "speed") speed = arg ? number(kind, arg) : undefined;
      else if (kind === "voice") voice = arg || undefined;
      else if (kind === "at") pendingAt = number(kind, arg);
    }
  }
  addText(source.slice(position));
  flush();
  const stray = /\{[a-z]+(?::[^{}]*)?\}/i.exec(segments.map((s) => s.text).join(" "));
  if (stray) throw new Error(`unknown directive ${stray[0]} (known: pause, cue, at, emph, speed, voice, break)`);

  if (splitSentences) {
    segments = segments.flatMap((segment) => {
      let offset = 0;
      return segment.text
        .split(SENTENCE_END)
        .filter((part) => part.trim())
        .map((part, k) => {
          const n = splitWords(part).length;
          const own = segment.cues.filter(([, i]) => i >= offset && i < offset + n).map(([name, i]): [string, number] => [name, i - offset]);
          offset += n;
          return { ...segment, text: part.trim(), pauseBefore: k === 0 ? segment.pauseBefore : 0, cues: own, at: k === 0 ? segment.at : undefined };
        });
    });
  }
  return { segments, pauseAfter: pendingPause, endCues: [...pendingCues] };
}
