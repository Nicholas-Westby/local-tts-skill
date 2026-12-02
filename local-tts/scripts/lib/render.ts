// Script in, finished audio out, with exact timing bookkeeping.
//
// Pauses: neighbouring segments that share a voice and a speed are synthesized in ONE call. The audio is cut
// at the silence the model left at each boundary and joined again with exactly the silence asked for. The
// delivery stays that of an ordinary read; only the pauses change. (Synthesizing each piece on its own changes
// how it is spoken: measured, the pace of a 60-word script fell from 204 to 185 words per minute.) Where the
// model left less than 30 ms of silence, the text on either side of that one boundary is synthesized
// separately; `notes` in the result says when that happened.
//
// Timeline: with {at:T} marks the script is cut into blocks and each block is placed so that its first word
// starts at T. A block too long for its window is synthesized again at a higher speaking rate.
import { writeFileSync } from "node:fs";
import { type TimedWord, acousticOnsets, concat, fadeEdges, frameRms, refineWordEnds, round, silence, trimSilence, writeWav } from "./audio.ts";
import { type Kokoro, SAMPLE_RATE } from "./kokoro.ts";
import { EMPH, type Script, type Segment, displayText, parse, plainText, splitWords } from "./markup.ts";
import { type MasterReport, emphasize, highpass, master } from "./master.ts";

const SR = SAMPLE_RATE;
const LEAD_IN_S = 0.08;
const TAIL_S = 0.25;

export interface Cue {
  name: string;
  /** Index into `words`; null for a cue after the last word. */
  word: number | null;
  /** Seconds from the start of the audio. */
  t: number;
  /** For {at:T} marks: the time that was asked for. */
  target?: number;
}
export interface SegmentInfo {
  start: number;
  end: number;
  text: string;
  speed: number;
  voice: string;
  first_word: number;
  n_words: number;
}
export interface FitRow {
  text: string;
  target_s: number | null;
  start_s: number;
  miss_ms: number | null;
  rate: number;
  renders: number;
  end_s: number;
  slack_s: number | null;
  fits: boolean;
}
export interface Rendered {
  audio: Float32Array;
  words: TimedWord[];
  cues: Cue[];
  segments: SegmentInfo[];
  phonemes: string[];
  guessedWords: string[];
  notes: string[];
  fit?: FitRow[];
}
export interface RenderOptions {
  voice: string;
  speed?: number;
  /** Silence between segments that have no {pause:x} of their own. */
  gap?: number;
  /** With {at:T}: the fastest rate a block may be re-synthesized at, and the silence kept before each mark. */
  maxSpeed?: number;
  minGap?: number;
}

interface Piece {
  audio: Float32Array;
  words: TimedWord[];
  phonemes: string;
  guessedWords: string[];
}

/** Synthesize a group in one call and cut it at the silences between its segments. */
async function onePass(engine: Kokoro, group: Segment[], voice: string, speed: number): Promise<{ pieces: Piece[] } | { why: string; boundary?: number }> {
  const speech = await engine.synth(group.map((s) => s.text).join(" "), voice, speed);
  const { audio, words } = speech;
  const counts = group.map((s) => splitWords(s.text).length);
  const expected = counts.reduce((a, b) => a + b, 0);
  if (words.length !== expected) return { why: `the model returned ${words.length} words for ${expected} in the script` };
  const hop = Math.floor(SR * 0.005);
  const rms = frameRms(audio, SR, 5);
  const loudest = rms.reduce((m, v) => Math.max(m, v), 0);
  if (!loudest) return { why: "silent audio" };
  const quiet = Array.from(rms, (v) => v < loudest * 0.01); // 40 dB under the loudest frame

  const cuts: [number, number][] = []; // the silence at each boundary: [first sample, sample after the last]
  for (let k = 0, j = 0; k < counts.length - 1; k++) {
    j += counts[k];
    const before = words[j - 1];
    const after = words[j];
    const where = `before "${group[k + 1].text.slice(0, 24)}"`;
    const lo = Math.max(0, Math.floor(Math.trunc((before.e - 0.08) * SR) / hop));
    const hi = Math.min(quiet.length, Math.floor(Math.trunc((after.s + 0.05) * SR) / hop) + 1);
    let best: [number, number] | undefined;
    for (let i = lo, start = -1; i <= hi; i++) {
      const q = i < hi && quiet[i];
      if (q && start < 0) start = i;
      else if (!q && start >= 0) {
        if (!best || i - start > best[1] - best[0]) best = [start, i];
        start = -1;
      }
    }
    if (!best) return { why: `no silence at the boundary ${where}`, boundary: k };
    let [a, b] = best;
    while (a > 0 && quiet[a - 1]) a--; // the search window may have clipped the silence: take all of it
    while (b < quiet.length && quiet[b]) b++;
    if ((b - a) * hop < 0.03 * SR) return { why: `only ${(b - a) * 5} ms of silence at the boundary ${where}`, boundary: k };
    if (a * hop <= before.s * SR || b * hop >= after.e * SR || (cuts.length && a * hop < cuts[cuts.length - 1][1])) {
      return { why: `the silence found ${where} does not lie between the two words`, boundary: k };
    }
    cuts.push([a * hop, b * hop]);
  }

  const pad = Math.floor(0.015 * SR);
  const pieces: Piece[] = [];
  for (let k = 0, start = 0, w0 = 0; k < counts.length; k++) {
    const mid = k < cuts.length ? Math.floor((cuts[k][0] + cuts[k][1]) / 2) : 0;
    const end = k < cuts.length ? Math.min(cuts[k][0] + pad, mid) : audio.length;
    const length = (end - start) / SR;
    const clamp = (t: number) => Math.min(Math.max(t - start / SR, 0), length);
    pieces.push({
      audio: audio.subarray(start, end),
      words: words.slice(w0, w0 + counts[k]).map((w) => ({ w: w.w, s: clamp(w.s), e: clamp(w.e) })),
      phonemes: k === 0 ? speech.phonemes : "",
      guessedWords: k === 0 ? speech.guessedWords : [],
    });
    w0 += counts[k];
    if (k < cuts.length) start = Math.max(cuts[k][1] - pad, mid);
  }
  return { pieces };
}

/** One piece of audio per segment of a group that shares a voice and a speed. */
async function synthesizePieces(engine: Kokoro, group: Segment[], voice: string, speed: number, notes: string[]): Promise<Piece[]> {
  if (group.length === 1) return [await engine.synth(group[0].text, voice, speed)];
  const result = await onePass(engine, group, voice, speed);
  if ("pieces" in result) return result.pieces;
  if (result.boundary === undefined) {
    notes.push(`separate synthesis calls for ${group.length} segments (${result.why})`);
    const pieces: Piece[] = [];
    for (const segment of group) pieces.push(await engine.synth(segment.text, voice, speed));
    return pieces;
  }
  notes.push(`separate synthesis calls on either side of one boundary (${result.why})`);
  return [
    ...(await synthesizePieces(engine, group.slice(0, result.boundary + 1), voice, speed, notes)),
    ...(await synthesizePieces(engine, group.slice(result.boundary + 1), voice, speed, notes)),
  ];
}

/**
 * A word that follows silence starts where its sound starts. The model's own boundary is up to 80 ms late
 * there on soft consonants (s, n, m), and these are the words that cues, marks and captions lean on: the first
 * word of every piece, and words after punctuation where the model paused. Other starts are the model's.
 */
function snapStarts(audio: Float32Array, words: TimedWord[]): void {
  acousticOnsets(highpass(audio, SR), SR, words, 0.12).forEach((onset, i) => {
    const word = words[i];
    if (onset === undefined || onset > word.s + 0.06 || onset >= word.e) return;
    if (i > 0 && !/[^\p{L}\p{N}]$/u.test(words[i - 1].w)) return;
    word.s = onset;
    if (i > 0) words[i - 1].e = Math.max(words[i - 1].s, Math.min(words[i - 1].e, onset));
  });
}

/**
 * Segments joined back to back with exact gaps. Times are relative to the first sample.
 * `leadIn` is the silence before the first segment; null for a block placed by {at:T}, whose own pause is not used.
 */
function joinPieces(segments: Segment[], pieces: Piece[], options: Required<RenderOptions>, rate: number, leadIn: number | null) {
  const parts: Float32Array[] = [];
  const words: TimedWord[] = [];
  const cues: { name: string; word: number }[] = [];
  const info: SegmentInfo[] = [];
  let position = 0;
  const add = (a: Float32Array) => {
    parts.push(a);
    position += a.length;
  };
  if (leadIn !== null) add(silence(leadIn, SR));
  segments.forEach((segment, i) => {
    if (i > 0 || (leadIn !== null && segment.pauseBefore)) add(silence((segment.pauseBefore || options.gap) / rate, SR)); // pauses shrink with the rate too
    const trimmed = trimSilence(pieces[i].audio, SR);
    const audio = fadeEdges(trimmed.audio, SR);
    const start = position / SR;
    const length = audio.length / SR;
    const first = words.length;
    const place = (t: number) => Math.min(Math.max(t - trimmed.cut / SR, 0), length);
    const local = pieces[i].words.map((w) => ({ w: w.w, s: place(w.s), e: place(w.e) }));
    snapStarts(trimmed.audio, local);
    for (const w of local) words.push({ w: w.w, s: w.s + start, e: w.e + start });
    for (const [name, index] of segment.cues) cues.push({ name, word: Math.min(first + index, words.length - 1) });
    add(audio);
    info.push({
      start,
      end: position / SR,
      text: segment.text,
      speed: round((segment.speed ?? options.speed) * rate, 3),
      voice: segment.voice ?? options.voice,
      first_word: first,
      n_words: pieces[i].words.length,
    });
  });
  return { audio: concat(parts), words, cues, segments: info };
}

/** Synthesize a parsed script. */
export async function render(engine: Kokoro, script: Script, renderOptions: RenderOptions): Promise<Rendered> {
  const options: Required<RenderOptions> = { speed: 1, gap: 0.3, maxSpeed: 1.3, minGap: 0.12, ...renderOptions };
  const settings = (s: Segment) => `${s.voice ?? options.voice}\n${s.speed ?? options.speed}`;
  const notes: string[] = [];

  // Normal-rate audio for every segment, from as few synthesis calls as the model's own pauses allow.
  const normal = new Map<Segment, Piece>();
  for (let i = 0; i < script.segments.length; ) {
    let j = i + 1;
    while (j < script.segments.length && settings(script.segments[j]) === settings(script.segments[i])) j++;
    const group = script.segments.slice(i, j);
    const pieces = await synthesizePieces(engine, group, group[0].voice ?? options.voice, group[0].speed ?? options.speed, notes);
    group.forEach((segment, k) => normal.set(segment, pieces[k]));
    i = j;
  }
  const pieceList = [...normal.values()];
  const out: Rendered = {
    audio: new Float32Array(0),
    words: [],
    cues: [],
    segments: [],
    phonemes: pieceList.map((p) => p.phonemes).filter(Boolean),
    guessedWords: [...new Set(pieceList.flatMap((p) => p.guessedWords))],
    notes,
  };
  const parts: Float32Array[] = [];
  let position = 0; // samples written
  const append = (block: ReturnType<typeof joinPieces>, extraCue?: Cue) => {
    const t0 = position / SR;
    const first = out.words.length;
    for (const w of block.words) out.words.push({ w: w.w, s: round(w.s + t0, 3), e: round(w.e + t0, 3) });
    if (extraCue) out.cues.push({ ...extraCue, word: first, t: out.words[first].s });
    for (const c of block.cues) out.cues.push({ name: c.name, word: first + c.word, t: out.words[first + c.word].s });
    for (const s of block.segments) out.segments.push({ ...s, start: round(s.start + t0, 3), end: round(s.end + t0, 3), first_word: s.first_word + first });
    parts.push(block.audio);
    position += block.audio.length;
  };

  if (!script.segments.some((s) => s.at !== undefined)) {
    append(joinPieces(script.segments, pieceList, options, 1, LEAD_IN_S));
  } else {
    // A block starts at every {at:T}.
    const blocks: Segment[][] = [];
    for (const segment of script.segments) {
      if (segment.at !== undefined || !blocks.length) blocks.push([segment]);
      else blocks[blocks.length - 1].push(segment);
    }
    out.fit = [];
    for (let b = 0; b < blocks.length; b++) {
      const block = blocks[b];
      const target = block[0].at;
      const next = blocks.slice(b + 1).find((later) => later[0].at !== undefined)?.[0].at;
      const history: [number, number][] = []; // [1 / rate, block duration] of every render so far
      let rate = 1;
      let joined: ReturnType<typeof joinPieces>;
      let start = 0;
      let overrun = 0;
      for (;;) {
        let pieces = block.map((s) => normal.get(s)!);
        if (rate !== 1) {
          pieces = [];
          for (const s of block) pieces.push(await engine.synth(s.text, s.voice ?? options.voice, (s.speed ?? options.speed) * rate));
        }
        joined = joinPieces(block, pieces, options, rate, null);
        const onset = joined.words[0]?.s ?? 0.015; // where the first word starts inside the block
        start = Math.max(target === undefined ? (b === 0 ? LEAD_IN_S : 0) : target - onset, position / SR);
        const length = joined.audio.length / SR;
        overrun = next === undefined ? 0 : start + length - (next - options.minGap);
        history.push([1 / rate, length]);
        if (overrun <= 0.005 || rate >= options.maxSpeed - 1e-6 || history.length >= 6) break;
        // Duration is not proportional to 1/rate (each sound lasts a whole number of 25 ms frames), so after
        // the first retry the next rate comes from a straight line through the last two measurements.
        const want = (length - overrun) * 0.99;
        let x = ((1 / rate) * want) / length;
        const [[x1, d1], [x2, d2]] = history.length >= 2 ? history.slice(-2) : [[0, 0], [0, 0]];
        if (Math.abs(x2 - x1) > 1e-6) {
          const slope = (d2 - d1) / (x2 - x1);
          x = slope > 1e-6 ? x2 + (want - d2) / slope : (x2 * want) / d2;
        }
        rate = Math.min(options.maxSpeed, Math.max(rate * 1.01, 1 / Math.max(x, 1e-3)));
      }
      const startSample = Math.round(start * SR);
      if (startSample > position) {
        parts.push(silence((startSample - position) / SR, SR));
        position = startSample;
      }
      const first = out.words.length;
      append(joined, target === undefined ? undefined : { name: `at ${target}s`, word: first, t: 0, target });
      const achieved = out.words[first].s;
      out.fit.push({
        text: block.map((s) => s.text).join(" ").slice(0, 80),
        target_s: target ?? null,
        start_s: achieved,
        miss_ms: target === undefined ? null : round((achieved - target) * 1000, 1),
        rate: round(rate, 3),
        renders: history.length,
        end_s: round(position / SR, 3),
        slack_s: next === undefined ? null : round(next - position / SR, 3),
        fits: overrun <= 0.005,
      });
    }
  }
  parts.push(silence(script.pauseAfter || TAIL_S, SR));
  out.audio = concat(parts);
  for (const name of script.endCues) if (name !== EMPH) out.cues.push({ name, word: null, t: round(out.audio.length / SR, 3) });
  return out;
}

export interface Settings extends RenderOptions {
  splitSentences?: boolean;
  /** High-pass, gentle compression, loudness target, peak limit. On by default: raw output is quiet and uneven between voices. */
  master?: boolean;
  lufs?: number;
  /** Level lift for words marked {emph}, in dB. */
  emphDb?: number;
}
export interface Produced extends Rendered {
  /** The script without directives or pronunciation markup: what the audio should say. */
  text: string;
  /** The same with [word](/phonemes/) markup kept: what to compare a recogniser's transcript with. */
  spoken: string;
  emphasized: number[];
  mastering?: MasterReport;
  synthSeconds: number;
}

/**
 * The one path from script text to a finished clip: parse, synthesize, emphasize, master.
 * Emphasis and mastering do not move any word in time.
 */
export async function produce(engine: Kokoro, source: string, settings: Settings): Promise<Produced> {
  const script = parse(source, settings.splitSentences);
  if (!script.segments.length) throw new Error("the script has no text to speak");
  const started = performance.now();
  const rendered = await render(engine, script, settings);
  const synthSeconds = (performance.now() - started) / 1000;

  const emphasized = rendered.cues.filter((c) => c.name === EMPH && c.word !== null).map((c) => c.word as number);
  let audio = rendered.audio;
  if (emphasized.length && (settings.emphDb ?? 3)) {
    const ends = refineWordEnds(audio, SR, rendered.words);
    audio = emphasize(audio, SR, emphasized.map((i): [number, number] => [ends[i].s, ends[i].e]), settings.emphDb ?? 3);
  }
  let mastering: MasterReport | undefined;
  if (settings.master ?? true) ({ audio, report: mastering } = master(audio, SR, settings.lufs ?? -16));
  return {
    ...rendered,
    audio,
    words: refineWordEnds(audio, SR, rendered.words), // ends: where each word's sound stops, not where the next word starts
    cues: rendered.cues.filter((c) => c.name !== EMPH),
    text: displayText(plainText(script)),
    spoken: plainText(script),
    emphasized,
    mastering,
    synthSeconds,
  };
}

/**
 * Write OUT.wav and OUT.json. The JSON holds the text, the settings and the time of every word, cue and
 * segment; `extra` adds fields such as the persona. Returns the JSON's path.
 */
export function writeClip(wavPath: string, made: Produced, source: string, settings: Settings, extra: Record<string, unknown> = {}): string {
  writeWav(wavPath, made.audio, SR);
  const path = wavPath.replace(/\.wav$/, ".json");
  const sidecar = {
    text: made.text,
    script: source.trim(),
    voice: settings.voice,
    speed: settings.speed ?? 1,
    gap: settings.gap ?? 0.3,
    split_sentences: settings.splitSentences ?? false,
    ...extra,
    sample_rate: SR,
    duration_s: round(made.audio.length / SR, 3),
    words: made.words,
    cues: made.cues,
    segments: made.segments,
    ...(made.fit ? { fit: made.fit } : {}),
    emphasized_words: made.emphasized,
    guessed_words: made.guessedWords,
    notes: made.notes,
    phonemes: made.phonemes,
    ...(made.mastering ? { mastering: made.mastering } : {}),
    synth_s: round(made.synthSeconds, 2),
  };
  writeFileSync(path, JSON.stringify(sidecar, null, 1));
  return path;
}
