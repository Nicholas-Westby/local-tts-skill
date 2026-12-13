// Kokoro-82M through ONNX Runtime: text in; 24 kHz audio and the time of every word out.
//
// Word timings come from the model itself. Kokoro predicts a duration for every input token, so the running
// sum of those durations says where each word starts: no speech recogniser, no forced alignment, no extra
// memory. Measured against the physical onset of the sound, the reported starts are off by 19 ms on average.
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { type TimedWord, concat, frameRms, median, silence, silenceBetween } from "./audio.ts";
import { type G2P, type G2PToken, createG2P } from "./g2p.ts";
import { splitWords } from "./markup.ts";
import { highpass } from "./master.ts";
import { type Session, defaultThreads, modelFile, openSession, tensor } from "./ort.ts";
import { ASSETS, MODELS } from "./paths.ts";

export const SAMPLE_RATE = 24000;
export const SLIDERS = ["pitch", "range", "pace", "fall"] as const;
export type Slider = (typeof SLIDERS)[number];
export type Precision = "fp32" | "int8";

const MAX_TOKENS = 510; // the model's limit, and the number of style rows in a voice
const CALL_TOKENS = MAX_TOKENS - 2; // the most one call is given
const ROW = 256; // one style row: 128 numbers for the timbre, then 128 for the delivery
const ONSET_SHIFT_S = -0.03; // the sound starts a median 30 ms before the boundary the durations give
const PUNCTUATION = new Set(";:,.!?—–…\"«»“”()[]{}¡¿");
const MODEL_FILES: Record<Precision, string> = { fp32: "kokoro-v1.0.onnx", int8: "kokoro-v1.0.int8.onnx" };

/** `near`: the word with its neighbours, as written; `times`: how often this word was given this reading. */
export interface ChosenWord { word: string; phonemes: string; is: string; other: string; otherIs: string; near: string; times: number }

export interface Speech {
  audio: Float32Array;
  /** One entry per whitespace-separated word of the text, in seconds from the start of `audio`. */
  words: TimedWord[];
  phonemes: string;
  /** Words missing from the pronunciation dictionaries, spelled out by rule: the ones worth listening to. */
  guessedWords: string[];
  /** Names that only the second dictionary (CMUdict) has, each with its sounds: a few in a hundred are wrong there. */
  namedWords: string[];
  /** Words in capitals that no dictionary has, spelled letter by letter although they may be said as words ("NTLDR"). */
  spelledWords: string[];
  /** Words with two readings ("lives", "record"), with the one chosen from the context. */
  chosenWords: ChosenWord[];
  /** Where a text too long for one call of the model was cut and joined again; empty for most texts. */
  joints: Joint[];
}

// A text longer than one call takes (about 90 words) is cut into pieces and the audio joined again. The places
// a text can be cut, best first; the last three are inside a sentence and are used only when a single
// sentence is too long for one call.
export const CUTS = ["paragraph", "sentence", "clause", "comma", "word"] as const;
export type Cut = (typeof CUTS)[number];
export interface Joint {
  /** Index into `words` of the last word before the joint. */
  word: number;
  at: Cut;
  /** Seconds of silence between the two pieces. */
  pause: number;
}
// What a cut of each kind costs when the pieces are chosen, against CALL_COST for one more call: paragraph
// ends are free, sentence ends nearly so, and a cut inside a sentence costs more than any number of calls.
const CUT_COST: Record<Cut, number> = { paragraph: 0, sentence: 3, clause: 300, comma: 600, word: 3000 };
const CALL_COST = 6;
const SHORT_PIECE = 100; // tokens: a piece shorter than this is avoided where it costs nothing else

interface Break {
  cut: Cut;
  /** A line ends here: without punctuation of its own it is read as the end of a sentence. */
  line: boolean;
}
/**
 * How a list of texts will be said. A word's reading can depend on the lines around it ("lead", "lives"), so
 * the whole is read once, and a part of it spoken alone (`partOf`) keeps the readings it has in the whole.
 */
export interface Reading {
  tokens: G2PToken[];
  /** What follows a word that ends a line or a text, by the word's index. */
  breaks: Map<number, Break>;
  /** The number of words in each text. */
  counts: number[];
}
interface Unit {
  tokens: G2PToken[];
  size: number;
  /** The kind of place the gap after this word is. */
  cut: Cut;
  /** The place of the word's last token in the reading. */
  last: number;
}
interface Piece {
  audio: Float32Array;
  /** Seconds from the start of this piece's audio. */
  words: TimedWord[];
  phonemes: string;
}

/**
 * The structure the model never sees: where each text of the list ends, and where lines end inside one.
 * Returns the whole as one line and what follows each word that ends a line or a text.
 */
function layout(texts: string[]): { flat: string; breaks: Map<number, Break>; counts: number[] } {
  const breaks = new Map<number, Break>();
  const lines: string[] = [];
  const counts: number[] = [];
  let words = 0;
  for (const text of texts) {
    const before = words;
    let pending: Break | undefined;
    for (const line of text.split("\n")) {
      const n = splitWords(line).length;
      if (!n) {
        if (pending) pending.cut = "paragraph"; // a blank line
        continue;
      }
      if (pending) breaks.set(words - 1, pending);
      lines.push(line.trim());
      words += n;
      pending = { cut: "sentence", line: true };
    }
    // The end of a text is the best place to cut; it is the end of a line only if the text says so.
    if (words > before) breaks.set(words - 1, { cut: "paragraph", line: /\n\s*$/.test(text) });
    counts.push(words - before);
  }
  if (breaks.get(words - 1)?.line === false) breaks.delete(words - 1); // nothing follows the last word
  return { flat: lines.join(" "), breaks, counts };
}

/** Rejoin already resolved segments without running the dictionaries again. */
export function joinReadings(texts: string[], parts: G2PToken[][]): Reading {
  const { breaks, counts } = layout(texts);
  const tokens: G2PToken[] = [];
  for (const part of parts) {
    if (tokens.length) tokens[tokens.length - 1] = { ...tokens[tokens.length - 1], whitespace: " " };
    for (const token of part) tokens.push(token);
  }
  if (tokens.length) tokens[tokens.length - 1] = { ...tokens[tokens.length - 1], whitespace: "" };
  return { tokens, breaks, counts };
}

/** The texts `from` up to `to` of a reading, as a reading of their own. */
export function partOf(reading: Reading, from: number, to: number): Reading {
  const sum = (counts: number[]) => counts.reduce((a, b) => a + b, 0);
  const first = sum(reading.counts.slice(0, from));
  const n = sum(reading.counts.slice(from, to));
  const tokens: G2PToken[] = [];
  let word = 0; // a word ends at a token that is followed by whitespace
  for (const token of reading.tokens) {
    if (word >= first && word < first + n) tokens.push(token);
    if (token.whitespace) word++;
  }
  if (tokens.length) tokens[tokens.length - 1] = { ...tokens[tokens.length - 1], whitespace: "" };
  const breaks = new Map<number, Break>();
  for (const [at, brk] of reading.breaks) if (at >= first && at < first + n) breaks.set(at - first, brk);
  if (breaks.get(n - 1)?.line === false) breaks.delete(n - 1);
  return { tokens, breaks, counts: reading.counts.slice(from, to) };
}

/** The first and last sample that carry sound, 40 dB under the loudest 5 ms. Pass audio with rumble removed. */
function soundEdges(audio: Float32Array): [number, number] {
  const hop = Math.floor(SAMPLE_RATE * 0.005);
  const rms = frameRms(audio, SAMPLE_RATE, 5);
  const floor = rms.reduce((m, v) => Math.max(m, v), 0) * 0.01;
  let first = 0;
  let last = rms.length - 1;
  while (first < last && rms[first] <= floor) first++;
  while (last > first && rms[last] <= floor) last--;
  return [first * hop, Math.min(audio.length, (last + 1) * hop)];
}

/**
 * Divide words into pieces of at most `limit` tokens each, cutting at the best places there are: the division
 * with the lowest total cost (CUT_COST for each cut, CALL_COST for each piece). `sizes[i]` counts the space
 * after word i when it has one (`spaced[i]`). Returns the index one past the last word of each piece.
 */
export function planPieces(sizes: number[], cuts: Cut[], spaced: boolean[], limit = CALL_TOKENS): number[] {
  const n = sizes.length;
  const total = new Float64Array(n + 1);
  sizes.forEach((size, i) => (total[i + 1] = total[i] + size));
  if (!n) return [];
  if (total[n] - (spaced[n - 1] ? 1 : 0) <= limit) return [n];
  const cost = new Float64Array(n + 1).fill(Infinity);
  const from = new Int32Array(n + 1);
  cost[0] = 0;
  for (let j = 1; j <= n; j++) {
    for (let i = j - 1; i >= 0; i--) {
      const size = total[j] - total[i] - (spaced[j - 1] ? 1 : 0);
      if (size > limit && i < j - 1) break; // (a single word over the limit gets a call to itself, and fails there)
      const c = cost[i] + CALL_COST + (j < n ? CUT_COST[cuts[j - 1]] : 0) + Math.max(0, SHORT_PIECE - size) * 0.1;
      if (c < cost[j]) {
        cost[j] = c;
        from[j] = i;
      }
    }
  }
  const ends: number[] = [];
  for (let j = n; j > 0; j = from[j]) ends.unshift(j);
  return ends;
}

/** The name of the voice that gives a spec its timbre: "timbre=bm_george;pace=-1" -> "bm_george". */
export function timbreOf(spec: string): string {
  const fields = spec.includes("=") ? parseFields(spec) : { timbre: spec };
  return (fields.timbre ?? fields.prosody ?? "").split("+")[0].split("*")[0].trim();
}

function parseFields(spec: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const part of spec.split(";")) {
    if (!part.trim()) continue;
    const at = part.indexOf("=");
    if (at < 0) throw new Error(`voice spec "${spec}": "${part.trim()}" is not key=value`);
    fields[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return fields;
}

function float16(bits: number): number {
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  const magnitude = exponent === 0 ? fraction * 2 ** -24 : exponent === 31 ? (fraction ? NaN : Infinity) : (1 + fraction / 1024) * 2 ** (exponent - 15);
  return bits & 0x8000 ? -magnitude : magnitude;
}

/** voices-v1.0.bin is an uncompressed .npz (a zip of .npy arrays). Index it without reading the arrays. */
function indexVoices(path: string): Map<string, { offset: number; bytes: number }> {
  const index = new Map<string, { offset: number; bytes: number }>();
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(30);
    for (let at = 0; readSync(fd, head, 0, 30, at) === 30 && head.readUInt32LE(0) === 0x04034b50; ) {
      if (head.readUInt16LE(8) !== 0) throw new Error(`${path}: compressed entries are not supported`);
      const nameLength = head.readUInt16LE(26);
      const extraLength = head.readUInt16LE(28);
      const rest = Buffer.alloc(nameLength + extraLength);
      readSync(fd, rest, 0, rest.length, at + 30);
      let bytes = head.readUInt32LE(18);
      for (let q = nameLength; bytes === 0xffffffff && q + 4 <= rest.length; q += 4 + rest.readUInt16LE(q + 2)) {
        if (rest.readUInt16LE(q) === 1) bytes = Number(rest.readBigUInt64LE(q + 4)); // zip64: the size is in the extra field
      }
      const offset = at + 30 + rest.length;
      index.set(rest.toString("utf8", 0, nameLength).replace(/\.npy$/, ""), { offset, bytes });
      at = offset + bytes;
    }
  } finally {
    closeSync(fd);
  }
  return index;
}

export class Kokoro {
  readonly precision: Precision;
  readonly threads: number;
  private session: Session | undefined;
  private vocab: Record<string, number>;
  private voicesPath: string;
  private voiceIndex: Map<string, { offset: number; bytes: number }>;
  private packs = new Map<string, Float32Array>();
  private sliders: Float32Array | undefined;
  private g2p = new Map<boolean, Promise<G2P>>();

  private constructor(session: Session | undefined, precision: Precision, threads: number) {
    this.session = session;
    this.precision = precision;
    this.threads = threads;
    this.vocab = JSON.parse(readFileSync(join(ASSETS, "vocab.json"), "utf8"));
    this.voicesPath = modelFile("voices-v1.0.bin");
    this.voiceIndex = indexVoices(this.voicesPath);
  }

  static async load(options: { precision?: Precision; threads?: number; textOnly?: boolean } = {}): Promise<Kokoro> {
    const precision = options.precision ?? "fp32";
    if (!Object.hasOwn(MODEL_FILES, precision)) throw new Error(`unknown precision "${precision}": use fp32 or int8`);
    if (options.threads !== undefined && (!Number.isInteger(options.threads) || options.threads < 1)) throw new Error("--threads needs a positive integer");
    // On a single thread the 8-bit model returns no audio at all (NaN, ONNX Runtime 1.30 and 1.31 on ARM): give it two.
    const threads = Math.max(options.threads ?? defaultThreads(), precision === "int8" ? 2 : 1);
    if (options.textOnly) return new Kokoro(undefined, precision, threads);
    const file = modelFile(MODEL_FILES[precision], precision === "int8" ? "--int8" : "");
    return new Kokoro(await openSession(file, threads), precision, threads);
  }

  get voiceNames(): string[] {
    return [...this.voiceIndex.keys()].sort();
  }

  // ------------------------------------------------------------------------------------------------ voices

  /** One preset voice: 510 style rows of 256 numbers, one row per length of input. */
  private preset(name: string): Float32Array {
    const cached = this.packs.get(name);
    if (cached) return cached;
    const entry = this.voiceIndex.get(name);
    if (!entry) throw new Error(`unknown voice "${name}". English voices: ${this.voiceNames.filter((v) => /^[ab]/.test(v)).join(" ")}`);
    const npy = Buffer.alloc(entry.bytes);
    const fd = openSync(this.voicesPath, "r");
    try {
      readSync(fd, npy, 0, entry.bytes, entry.offset);
    } finally {
      closeSync(fd);
    }
    const headerAt = npy[6] === 1 ? 10 : 12;
    const dataAt = headerAt + (npy[6] === 1 ? npy.readUInt16LE(8) : npy.readUInt32LE(8));
    if (!npy.toString("latin1", headerAt, dataAt).includes("<f4") || npy.length - dataAt !== MAX_TOKENS * ROW * 4) throw new Error(`voice "${name}" has an unexpected layout`);
    const pack = new Float32Array(MAX_TOKENS * ROW);
    for (let i = 0; i < pack.length; i++) pack[i] = npy.readFloatLE(dataAt + i * 4);
    this.packs.set(name, pack);
    return pack;
  }

  /** "a" or "a*0.7+b*0.3": a weighted average of preset voices. */
  private blend(spec: string): Float32Array {
    const parts = spec.split("+").map((part) => {
      const [name, weight] = part.split("*").map((s) => s.trim());
      const w = weight === undefined ? 1 : Number(weight);
      if (!Number.isFinite(w) || w < 0) throw new Error(`voice spec "${spec}": invalid weight "${weight}"`);
      return { pack: this.preset(name), w };
    });
    const total = parts.reduce((sum, p) => sum + p.w, 0);
    if (!total || !Number.isFinite(total)) throw new Error(`voice spec "${spec}": weights must have a positive finite sum`);
    if (parts.length === 1) return parts[0].pack;
    const out = new Float32Array(MAX_TOKENS * ROW);
    for (const { pack, w } of parts) for (let i = 0; i < out.length; i++) out[i] += (pack[i] * w) / total;
    return out;
  }

  private sliderDirections(): Float32Array {
    if (!this.sliders) {
      const raw = readFileSync(join(ASSETS, "sliders.f16"));
      this.sliders = new Float32Array(raw.length / 2);
      for (let i = 0; i < this.sliders.length; i++) this.sliders[i] = float16(raw.readUInt16LE(i * 2));
    }
    return this.sliders;
  }

  /**
   * Resolve a voice spec to its style rows.
   *
   *   am_michael                               a preset voice
   *   am_michael*0.7+am_puck*0.3               a blend
   *   timbre=am_fenrir;range=+2;pitch=+0.3     a voice with its delivery moved by sliders, in steps
   *   timbre=af_heart;prosody=af_bella         the sound of one voice with the delivery of another
   *
   * One slider step is about 3.8 semitones of pitch, 1.3 semitones of pitch range, 19 words per minute of pace,
   * or 0.7 semitones of movement at sentence ends (negative fall = endings fall further). Beyond two steps the
   * result leaves the range of the preset voices: check it.
   */
  style(spec: string): Float32Array {
    const cached = this.packs.get(spec);
    if (cached) return cached;
    if (!spec.includes("=")) {
      const pack = this.blend(spec);
      if (this.packs.size > 80) this.packs.clear();
      this.packs.set(spec, pack);
      return pack;
    }
    const fields = parseFields(spec);
    const unknown = Object.keys(fields).filter((k) => k !== "timbre" && k !== "prosody" && !SLIDERS.includes(k as Slider));
    if (unknown.length) throw new Error(`voice spec "${spec}": unknown field ${unknown.join(", ")} (use timbre, prosody, ${SLIDERS.join(", ")})`);
    const base = fields.timbre ?? fields.prosody;
    if (!base) throw new Error(`voice spec "${spec}" names no voice: add timbre=VOICE`);
    const pack = Float32Array.from(this.blend(base));
    if (fields.prosody && fields.prosody !== base) {
      const prosody = this.blend(fields.prosody);
      for (let row = 0; row < MAX_TOKENS; row++) pack.set(prosody.subarray(row * ROW + 128, (row + 1) * ROW), row * ROW + 128);
    }
    SLIDERS.forEach((slider, s) => {
      if (fields[slider] === undefined) return;
      const steps = Number(fields[slider]);
      if (!Number.isFinite(steps)) throw new Error(`voice spec "${spec}": ${slider}=${fields[slider]} is not a number`);
      const direction = this.sliderDirections().subarray(s * MAX_TOKENS * 128, (s + 1) * MAX_TOKENS * 128);
      for (let row = 0; row < MAX_TOKENS; row++) for (let k = 0; k < 128; k++) pack[row * ROW + 128 + k] += steps * direction[row * 128 + k];
    });
    if (this.packs.size > 80) this.packs.clear(); // a tuning run tries many specs
    this.packs.set(spec, pack);
    return pack;
  }

  // ---------------------------------------------------------------------------------------------- synthesis

  /** Text to phoneme tokens. British voices (bf_, bm_) get British pronunciations. */
  phonemize(text: string, voice: string): Promise<G2PToken[]> {
    const british = timbreOf(voice).startsWith("b");
    if (!this.g2p.has(british)) this.g2p.set(british, createG2P({ british, dataDir: MODELS }));
    return this.g2p.get(british)!.then((g2p) => g2p(text));
  }

  /** How the texts will be said, read as one text: `synth` takes the result, or a part of it. */
  async read(texts: string[], voice: string): Promise<Reading> {
    const { flat, breaks, counts } = layout(texts);
    return { tokens: await this.phonemize(flat, voice), breaks, counts };
  }

  private size(token: G2PToken): number {
    let n = token.whitespace ? 1 : 0;
    for (const c of token.phonemes) if (c in this.vocab) n++;
    return n;
  }

  /** Words with their size for the model and the kind of place the gap after each is. */
  private units(tokens: G2PToken[], breaks: Map<number, Break>): Unit[] {
    const units: Unit[] = [];
    let current: G2PToken[] = [];
    const close = (last: number) => {
      if (!current.length) return;
      // Sentence marks are tokens of their own; the full stop of "Dr." is part of a word and has no phoneme.
      const ending = current.map((t) => t.phonemes).join("").replace(/[”"')\]]+$/, "").slice(-1);
      let cut: Cut = !ending ? "word" : ".!?…".includes(ending) ? "sentence" : ";:—".includes(ending) ? "clause" : ending === "," ? "comma" : "word";
      const brk = breaks.get(units.length);
      if (brk?.line && cut === "word") {
        // A heading or a list item on a line of its own: the model is given the full stop the line implies.
        const last = current[current.length - 1];
        current[current.length - 1] = { ...last, whitespace: "" };
        current.push({ ...last, text: "", phonemes: ".", rating: null });
        cut = "sentence";
      }
      if (brk?.cut === "paragraph") cut = "paragraph";
      units.push({ tokens: current, size: current.reduce((n, t) => n + this.size(t), 0), cut, last });
      current = [];
    };
    tokens.forEach((token, i) => {
      current.push(token);
      if (token.whitespace) close(i);
    });
    close(tokens.length - 1);
    return units;
  }

  /**
   * The words of a reading after which a sentence ends: where the model is given a full stop, a question mark
   * or the like, and where a line or a text ends. The full stops of "Dr. Lee", of "Dec. 2" and of a link's
   * text are none. Null if the reading's words are not the script's, which a caller must not paper over.
   */
  sentenceEnds(reading: Reading): Set<number> | null {
    const units = this.units(reading.tokens, reading.breaks);
    if (units.length !== reading.counts.reduce((a, b) => a + b, 0)) return null;
    return new Set(units.flatMap((unit, i) => (unit.cut === "sentence" || unit.cut === "paragraph" ? [i] : [])));
  }

  /**
   * The same ends as places in `reading.tokens`, for a listing: where a voice that pauses after sentences
   * pauses. A small letter after the mark means the sentence goes on: '"Who is there?" said a voice.'
   */
  sentenceEndTokens(reading: Reading): Set<number> {
    const units = this.units(reading.tokens, reading.breaks);
    const goesOn = (unit?: Unit) => /^["'“‘(\[]*\p{Ll}/u.test(unit?.tokens.map((t) => t.text).join("") ?? "");
    return new Set(units.flatMap((unit, i) => ((unit.cut === "sentence" || unit.cut === "paragraph") && (reading.breaks.has(i) || !goesOn(units[i + 1])) ? [unit.last] : [])));
  }

  /** One call of the model: the audio and the time of every word in it. */
  private async run(tokens: G2PToken[], pack: Float32Array, speed: number): Promise<Piece> {
    if (!this.session) throw new Error("load Kokoro without textOnly to synthesize speech");
    if (!Number.isFinite(speed) || speed <= 0) throw new Error("speed must be positive");
    const space = this.vocab[" "];
    const ids: number[] = [];
    const spans: [number, number][] = [];
    for (const token of tokens) {
      const from = ids.length;
      for (const c of token.phonemes) if (c in this.vocab) ids.push(this.vocab[c]);
      spans.push([from, ids.length]);
      if (token.whitespace) ids.push(space);
    }
    while (ids.length && ids[ids.length - 1] === space) ids.pop();
    const phonemes = tokens.map((t) => t.phonemes + t.whitespace).join("").trim();
    const text = tokens.map((t) => t.text + t.whitespace).join("").trim();
    if (ids.length > CALL_TOKENS) throw new Error(`"${text.slice(0, 40)}..." is one word of ${ids.length} sounds, more than the model takes in one call (${CALL_TOKENS}): put spaces in it`);

    const words: TimedWord[] = [];
    let audio: Float32Array = new Float32Array(0);
    let time = (_position: number) => 0;
    if (ids.length) {
      // The voice holds one style row per input length; the model is given the row for this call's length.
      const row = Math.min(ids.length, MAX_TOKENS) - 1;
      const result = await this.session.run({
        input_ids: tensor("int64", BigInt64Array.from([0, ...ids, 0], BigInt), [1, ids.length + 2]),
        style: tensor("float32", pack.slice(row * ROW, (row + 1) * ROW), [1, ROW]),
        speed: tensor("float32", Float32Array.of(speed), [1]),
      });
      audio = result.waveform.data as Float32Array;
      if (audio.some(Number.isNaN)) throw new Error(`the ${this.precision} model returned no audio for "${text.slice(0, 60)}..."; try --precision ${this.precision === "int8" ? "fp32" : "int8"}`);
      const durations = Array.from(result.duration.data as BigInt64Array, Number);
      // edges[k] = the sample where input position k starts; position 0 is the padding token before the text.
      const edges = [0];
      for (const d of durations) edges.push(edges[edges.length - 1] + d);
      const scale = audio.length / Math.max(edges[edges.length - 1], 1);
      const length = audio.length;
      time = (position: number) => Math.min(Math.max(edges[position] * scale + ONSET_SHIFT_S * SAMPLE_RATE, 0), length) / SAMPLE_RATE;
    }

    let word = "";
    let start: number | undefined;
    let end = 0;
    const closeWord = () => {
      if (word) {
        // a "word" with no speech in it (stray punctuation) gets zero length where the previous word ended
        const previous = words.length ? words[words.length - 1].e : 0;
        words.push(start === undefined ? { w: word, s: previous, e: previous } : { w: word, s: start, e: end });
      }
      word = "";
      start = undefined;
    };
    tokens.forEach((token, i) => {
      const [from, to] = spans[i];
      word += token.text;
      if (to > from && ![...token.phonemes].every((c) => PUNCTUATION.has(c))) {
        start ??= time(from + 1);
        end = time(to + 1);
      }
      if (token.whitespace) closeWord();
    });
    closeWord();
    return { audio, words, phonemes };
  }

  /**
   * Speak `text`. `speed` multiplies the speaking rate (the model speaks faster; nothing is stretched).
   * The text may use `[word](/phonemes/)` to force a pronunciation. A line break ends a line for good: a line
   * without punctuation at its end (a heading, a list item) is read as a sentence. Join wrapped lines first.
   *
   * A text too long for one call of the model is cut where it reads best: between the texts of a list (the
   * caller's own units), at blank lines, then at sentence ends, and inside a sentence only if that sentence
   * alone is too long. The pieces are joined with the pause the model itself makes at such a place elsewhere
   * in the text, so a joint sounds like any other sentence break.
   *
   * Give a `Reading` (from `read`, or a part of one) to speak words as they were read in a longer text.
   */
  async synth(text: string | string[] | Reading, voice = "af_heart", speed = 1): Promise<Speech> {
    const pack = this.style(voice);
    const { tokens, breaks } = typeof text === "string" ? await this.read([text], voice) : Array.isArray(text) ? await this.read(text, voice) : text;
    const units = this.units(tokens, breaks);
    const guessedWords = [...new Set(tokens.filter((t) => t.rating === 1).map((t) => t.text))];
    const namedWords = [...new Set(tokens.filter((t) => t.rating === 2 && /^\p{Lu}/u.test(t.text)).map((t) => `${t.text} /${t.phonemes}/`))];
    const spelledWords = [...new Set(tokens.filter((t) => t.spelled).map((t) => t.text))];
    const near = (i: number) => tokens.slice(Math.max(0, i - 3), i + 4).map((t) => t.text + t.whitespace).join("").trim();
    const chosenWords = tokens.flatMap((t, i) => (t.chosen ? [{ word: t.text, phonemes: t.phonemes, ...t.chosen, near: near(i), times: 1 }] : []));

    const pieces: Piece[] = [];
    const cuts: Cut[] = []; // the kind of place after each piece but the last
    let first = 0;
    const spaced = units.map((u) => Boolean(u.tokens[u.tokens.length - 1].whitespace));
    for (const end of planPieces(units.map((u) => u.size), units.map((u) => u.cut), spaced)) {
      const piece = await this.run(units.slice(first, end).flatMap((u) => u.tokens), pack, speed);
      if (piece.audio.length || piece.words.length) {
        pieces.push(piece);
        cuts.push(units[end - 1].cut);
      }
      first = end;
    }
    cuts.pop();
    const phonemes = pieces.map((p) => p.phonemes).filter(Boolean).join(" ");
    if (pieces.length < 2) return { audio: pieces[0]?.audio ?? new Float32Array(0), words: pieces[0]?.words ?? [], phonemes, guessedWords, namedWords, spelledWords, chosenWords, joints: [] };

    // The pauses the model made by itself inside the pieces, after a sentence and after a comma. Silence is
    // looked for with the rumble taken out: some voices leave a low hum where nothing is heard.
    const clean = pieces.map((piece) => highpass(piece.audio, SAMPLE_RATE));
    const natural = { sentence: [] as number[], comma: [] as number[] };
    let w = 0;
    pieces.forEach((piece, p) => {
      for (let k = 0; k + 1 < piece.words.length; k++) {
        const kind = units[w + k].cut;
        if (kind === "word") continue;
        natural[kind === "comma" || kind === "clause" ? "comma" : "sentence"].push(silenceBetween(clean[p], SAMPLE_RATE, piece.words[k], piece.words[k + 1]));
      }
      w += piece.words.length;
    });
    const sentencePause = median(natural.sentence) ?? 0.65 / speed;
    const commaPause = Math.min(median(natural.comma) ?? 0.3 / speed, sentencePause);
    const pauseAt = (cut: Cut) => (cut === "paragraph" || cut === "sentence" ? sentencePause : cut === "clause" || cut === "comma" ? commaPause : 0);

    // Join: the silence the model left at the inner edges is replaced by the pause for that kind of place.
    const pad = Math.floor(0.015 * SAMPLE_RATE);
    const fade = Math.floor(0.004 * SAMPLE_RATE);
    const parts: Float32Array[] = [];
    const words: TimedWord[] = [];
    const joints: Joint[] = [];
    let position = 0; // samples written
    pieces.forEach((piece, k) => {
      const [soundStart, soundEnd] = soundEdges(clean[k]);
      const from = k === 0 ? 0 : Math.max(0, soundStart - pad);
      const to = k === pieces.length - 1 ? piece.audio.length : Math.min(piece.audio.length, soundEnd + pad);
      const audio = piece.audio.subarray(from, to); // the model's own buffer: faded in place
      for (let i = 0; i < Math.min(fade, audio.length); i++) {
        if (k > 0) audio[i] *= i / fade;
        if (k < pieces.length - 1) audio[audio.length - 1 - i] *= i / fade;
      }
      const length = audio.length / SAMPLE_RATE;
      const place = (t: number) => Math.min(Math.max(t - from / SAMPLE_RATE, 0), length) + position / SAMPLE_RATE;
      for (const word of piece.words) words.push({ w: word.w, s: place(word.s), e: place(word.e) });
      parts.push(audio);
      position += audio.length;
      if (k < pieces.length - 1) {
        // the padding kept on both sides is part of the pause
        const gap = Math.max(0, Math.round(pauseAt(cuts[k]) * SAMPLE_RATE) - 2 * pad);
        parts.push(silence(gap / SAMPLE_RATE, SAMPLE_RATE));
        position += gap;
        joints.push({ word: words.length - 1, at: cuts[k], pause: (gap + 2 * pad) / SAMPLE_RATE });
      }
    });
    return { audio: concat(parts), words, phonemes, guessedWords, namedWords, spelledWords, chosenWords, joints };
  }
}
