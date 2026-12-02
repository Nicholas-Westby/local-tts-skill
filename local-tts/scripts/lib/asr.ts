// Speech recognition for round-trip checks: does the audio say what the script says?
//
// Moonshine base (Useful Sensors, MIT licence), 8-bit, run directly on ONNX Runtime with greedy decoding.
// It reads raw 16 kHz audio of any length, so cost and memory follow the length of the clip: about 30 times
// real time and 0.5 GB for the whole process. (Whisper small.en through the same runtime needs 1.6 to 3 GB,
// because its encoder always works on 30 seconds.)
import { readFileSync } from "node:fs";
import { frameRms, resample } from "./audio.ts";
import { type Session, type Tensor, modelFile, openSession, tensor } from "./ort.ts";

const RATE = 16000;
const START = 1; // <s>
const END = 2; // </s>
const HEADS = 8;
const HEAD_SIZE = 52;
const MAX_CHUNK_S = 20; // the model was trained on clips of up to 30 s
const MIN_CHUNK_S = 8;

/** Cut points (in samples) that split long audio into pieces of at most MAX_CHUNK_S, each cut inside a silence. */
export function cutPoints(audio: Float32Array, sr: number): number[] {
  const cuts: number[] = [];
  const hop = Math.floor(sr / 100);
  const rms = frameRms(audio, sr, 10);
  const floor = rms.reduce((m, v) => Math.max(m, v), 0) * 0.01; // 40 dB under the loudest frame
  let from = 0;
  while ((rms.length - from) * hop > MAX_CHUNK_S * sr) {
    const lo = from + MIN_CHUNK_S * 100;
    const hi = from + MAX_CHUNK_S * 100;
    // the longest silence in the window, or failing that its quietest frame
    let best = lo;
    let bestLength = 0;
    for (let i = lo, run = 0; i < hi; i++) {
      run = rms[i] < floor ? run + 1 : 0;
      if (run > bestLength) {
        bestLength = run;
        best = i - Math.floor(run / 2);
      }
    }
    if (!bestLength) for (let i = lo; i < hi; i++) if (rms[i] < rms[best]) best = i;
    cuts.push(best * hop);
    from = best;
  }
  return cuts;
}

export class Recognizer {
  private encoder: Session;
  private decoder: Session;
  private vocab: string[];

  private constructor(encoder: Session, decoder: Session, vocab: string[]) {
    this.encoder = encoder;
    this.decoder = decoder;
    this.vocab = vocab;
  }

  private static loaded?: Promise<Recognizer>;

  /** Loaded once per process. */
  static load(threads?: number): Promise<Recognizer> {
    return (Recognizer.loaded ??= (async () => {
      const tokenizer = JSON.parse(readFileSync(modelFile("moonshine-base-tokenizer.json"), "utf8"));
      const vocab: string[] = [];
      for (const [token, id] of Object.entries(tokenizer.model.vocab as Record<string, number>)) vocab[id] = token;
      return new Recognizer(
        await openSession(modelFile("moonshine-base-encoder.onnx"), threads),
        await openSession(modelFile("moonshine-base-decoder.onnx"), threads),
        vocab,
      );
    })());
  }

  /** Transcribe mono audio at any sample rate. */
  async transcribe(audio: Float32Array, sampleRate: number): Promise<string> {
    const x = resample(audio, sampleRate, RATE);
    const edges = [0, ...cutPoints(x, RATE), x.length];
    const texts: string[] = [];
    for (let i = 0; i + 1 < edges.length; i++) texts.push(await this.decode(x.subarray(edges[i], edges[i + 1])));
    return texts.filter(Boolean).join(" ");
  }

  private async decode(x: Float32Array): Promise<string> {
    if (x.length < RATE / 10) return "";
    const hidden = (await this.encoder.run({ input_values: tensor("float32", Float32Array.from(x), [1, x.length]) })).last_hidden_state;
    // Past keys and values start empty. Each step returns them for the next one; those that hold the encoder's
    // output are computed on the first step only.
    const past: Record<string, Tensor> = {};
    for (const name of this.decoder.inputNames) {
      if (name.startsWith("past_key_values.")) past[name] = tensor("float32", new Float32Array(0), [1, HEADS, 0, HEAD_SIZE]);
    }
    const tokens: number[] = [];
    const limit = Math.ceil((x.length / RATE) * 6.5); // speech has at most about 6.5 tokens a second: stops a runaway loop
    for (let last = START; tokens.length < limit; ) {
      const out = await this.decoder.run({
        input_ids: tensor("int64", BigInt64Array.of(BigInt(last)), [1, 1]),
        encoder_hidden_states: hidden,
        use_cache_branch: tensor("bool", [tokens.length > 0], [1]),
        ...past,
      });
      const logits = out.logits.data as Float32Array;
      last = 0;
      for (let i = 1; i < logits.length; i++) if (logits[i] > logits[last]) last = i;
      if (last === END) break;
      for (const [name, value] of Object.entries(out)) {
        if (name.startsWith("present.") && (tokens.length === 0 || name.includes(".decoder."))) past[name.replace("present.", "past_key_values.")] = value;
      }
      tokens.push(last);
    }
    return this.text(tokens);
  }

  private text(tokens: number[]): string {
    // Tokens are word pieces with "▁" for a space; bytes outside the vocabulary arrive as <0xNN>.
    const bytes: number[] = [];
    for (const id of tokens) {
      const piece = this.vocab[id];
      if (piece === undefined || id <= END) continue; // unknown, start and end markers
      const byte = /^<0x([0-9A-F]{2})>$/.exec(piece);
      if (byte) bytes.push(parseInt(byte[1], 16));
      else bytes.push(...Buffer.from(piece.replaceAll("▁", " "), "utf8"));
    }
    return Buffer.from(bytes).toString("utf8").trim();
  }
}
