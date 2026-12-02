// Kokoro-82M through ONNX Runtime: text in; 24 kHz audio and the time of every word out.
//
// Word timings come from the model itself. Kokoro predicts a duration for every input token, so the running
// sum of those durations says where each word starts: no speech recogniser, no forced alignment, no extra
// memory. Measured against the physical onset of the sound, the reported starts are off by 19 ms on average.
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { type TimedWord, concat } from "./audio.ts";
import { type G2P, type G2PToken, createG2P } from "./g2p.ts";
import { type Session, defaultThreads, modelFile, openSession, tensor } from "./ort.ts";
import { ASSETS, MODELS } from "./paths.ts";

export const SAMPLE_RATE = 24000;
export const SLIDERS = ["pitch", "range", "pace", "fall"] as const;
export type Slider = (typeof SLIDERS)[number];
export type Precision = "fp32" | "int8";

const MAX_TOKENS = 510; // the model's limit, and the number of style rows in a voice
const ROW = 256; // one style row: 128 numbers for the timbre, then 128 for the delivery
const ONSET_SHIFT_S = -0.03; // the sound starts a median 30 ms before the boundary the durations give
const PUNCTUATION = new Set(";:,.!?—–…\"«»“”()[]{}¡¿");
const MODEL_FILES: Record<Precision, string> = { fp32: "kokoro-v1.0.onnx", int8: "kokoro-v1.0.int8.onnx" };

export interface Speech {
  audio: Float32Array;
  /** One entry per whitespace-separated word of the text, in seconds from the start of `audio`. */
  words: TimedWord[];
  phonemes: string;
  /** Words missing from the pronunciation dictionaries, spelled out by rule: the ones worth listening to. */
  guessedWords: string[];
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
  private session: Session;
  private vocab: Record<string, number>;
  private voicesPath: string;
  private voiceIndex: Map<string, { offset: number; bytes: number }>;
  private packs = new Map<string, Float32Array>();
  private sliders: Float32Array | undefined;
  private g2p = new Map<boolean, Promise<G2P>>();

  private constructor(session: Session, precision: Precision, threads: number) {
    this.session = session;
    this.precision = precision;
    this.threads = threads;
    this.vocab = JSON.parse(readFileSync(join(ASSETS, "vocab.json"), "utf8"));
    this.voicesPath = modelFile("voices-v1.0.bin");
    this.voiceIndex = indexVoices(this.voicesPath);
  }

  static async load(options: { precision?: Precision; threads?: number } = {}): Promise<Kokoro> {
    const precision = options.precision ?? "fp32";
    if (!(precision in MODEL_FILES)) throw new Error(`unknown precision "${precision}": use fp32 or int8`);
    // On a single thread the 8-bit model returns no audio at all (NaN, ONNX Runtime 1.30 and 1.31 on ARM): give it two.
    const threads = Math.max(options.threads ?? defaultThreads(), precision === "int8" ? 2 : 1);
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
      if (!Number.isFinite(w)) throw new Error(`voice spec "${spec}": "${weight}" is not a number`);
      return { pack: this.preset(name), w };
    });
    if (parts.length === 1) return parts[0].pack;
    const total = parts.reduce((sum, p) => sum + p.w, 0);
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
    if (!spec.includes("=")) return this.blend(spec);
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

  private size(token: G2PToken): number {
    let n = token.whitespace ? 1 : 0;
    for (const c of token.phonemes) if (c in this.vocab) n++;
    return n;
  }

  /** Split tokens into pieces under the model's limit, at sentence ends where possible. */
  private chunks(tokens: G2PToken[], budget = 380): G2PToken[][] {
    const chunks: G2PToken[][] = [];
    let current: G2PToken[] = [];
    let n = 0;
    tokens.forEach((token, i) => {
      const size = this.size(token);
      if (current.length && n + size > MAX_TOKENS - 2) {
        chunks.push(current);
        current = [];
        n = 0;
      }
      current.push(token);
      n += size;
      const endsSentence = [".", "!", "?", "…"].includes(token.phonemes) || /[.!?…]$/.test(token.text);
      if (n >= budget && endsSentence && i + 1 < tokens.length) {
        chunks.push(current);
        current = [];
        n = 0;
      }
    });
    if (current.length) chunks.push(current);
    return chunks;
  }

  /**
   * Speak `text`. `speed` multiplies the speaking rate (the model speaks faster; nothing is stretched).
   * The text may use `[word](/phonemes/)` to force a pronunciation.
   */
  async synth(text: string, voice = "af_heart", speed = 1): Promise<Speech> {
    const pack = this.style(voice);
    const tokens = await this.phonemize(text, voice);
    const space = this.vocab[" "];
    const parts: Float32Array[] = [];
    const words: TimedWord[] = [];
    const phonemes: string[] = [];
    const guessed = new Set<string>();
    let offset = 0; // samples already produced

    for (const chunk of this.chunks(tokens)) {
      const ids: number[] = [];
      const spans: [number, number][] = [];
      for (const token of chunk) {
        const from = ids.length;
        for (const c of token.phonemes) if (c in this.vocab) ids.push(this.vocab[c]);
        spans.push([from, ids.length]);
        if (token.whitespace) ids.push(space);
        if (token.rating === 1) guessed.add(token.text);
      }
      while (ids.length && ids[ids.length - 1] === space) ids.pop();
      if (!ids.length) continue;

      // The voice holds one style row per input length; the model is given the row for this call's length.
      const row = Math.min(ids.length, MAX_TOKENS) - 1;
      const result = await this.session.run({
        input_ids: tensor("int64", BigInt64Array.from([0, ...ids, 0], BigInt), [1, ids.length + 2]),
        style: tensor("float32", pack.slice(row * ROW, (row + 1) * ROW), [1, ROW]),
        speed: tensor("float32", Float32Array.of(speed), [1]),
      });
      const audio = result.waveform.data as Float32Array;
      if (audio.some(Number.isNaN)) throw new Error(`the ${this.precision} model returned no audio for "${chunk.map((t) => t.text).join(" ").slice(0, 60)}..."; try --precision ${this.precision === "int8" ? "fp32" : "int8"}`);
      const durations = Array.from(result.duration.data as BigInt64Array, Number);

      // edges[k] = the sample where input position k starts; position 0 is the padding token before the text.
      const edges = [0];
      for (const d of durations) edges.push(edges[edges.length - 1] + d);
      const scale = audio.length / Math.max(edges[edges.length - 1], 1);
      const time = (position: number) => (Math.min(Math.max(edges[position] * scale + ONSET_SHIFT_S * SAMPLE_RATE, 0), audio.length) + offset) / SAMPLE_RATE;

      let word = "";
      let start: number | undefined;
      let end = 0;
      const closeWord = () => {
        if (word) {
          // a "word" with no speech in it (stray punctuation) gets zero length where the previous word ended
          const previous = words.length ? words[words.length - 1].e : offset / SAMPLE_RATE;
          words.push(start === undefined ? { w: word, s: previous, e: previous } : { w: word, s: start, e: end });
        }
        word = "";
        start = undefined;
      };
      chunk.forEach((token, i) => {
        const [from, to] = spans[i];
        word += token.text;
        if (to > from && ![...token.phonemes].every((c) => PUNCTUATION.has(c))) {
          start ??= time(from + 1);
          end = time(to + 1);
        }
        if (token.whitespace) closeWord();
      });
      closeWord();

      parts.push(audio);
      offset += audio.length;
      phonemes.push(chunk.map((t) => t.phonemes + t.whitespace).join("").trim());
    }
    return { audio: concat(parts), words, phonemes: phonemes.join(" "), guessedWords: [...guessed] };
  }
}
