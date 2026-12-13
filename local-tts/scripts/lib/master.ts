// Loudness measurement and the mastering chain: high-pass, gentle compression, loudness target, peak limit.
// Every step is zero-phase or sample-aligned, so word timings stay valid.
import { round, toDb } from "./audio.ts";

type Biquad = [b0: number, b1: number, b2: number, a1: number, a2: number];

function biquad(x: Float64Array, [b0, b1, b2, a1, a2]: Biquad): Float64Array {
  const y = new Float64Array(x.length);
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < x.length; i++) {
    const out = b0 * x[i] + z1;
    z1 = b1 * x[i] - a1 * out + z2;
    z2 = b2 * x[i] - a2 * out;
    y[i] = out;
  }
  return y;
}

function highpassSection(hz: number, q: number, sr: number): Biquad {
  const w = (2 * Math.PI * hz) / sr;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const c = Math.cos(w);
  return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, (-2 * c) / a0, (1 - alpha) / a0];
}

function highShelf(hz: number, q: number, gainDb: number, sr: number): Biquad {
  const A = 10 ** (gainDb / 40);
  const w = (2 * Math.PI * hz) / sr;
  const c = Math.cos(w);
  const k = 2 * Math.sqrt(A) * (Math.sin(w) / (2 * q));
  const a0 = A + 1 - (A - 1) * c + k;
  return [
    (A * (A + 1 + (A - 1) * c + k)) / a0,
    (-2 * A * (A - 1 + (A + 1) * c)) / a0,
    (A * (A + 1 + (A - 1) * c - k)) / a0,
    (2 * (A - 1 - (A + 1) * c)) / a0,
    (A + 1 - (A - 1) * c - k) / a0,
  ];
}

/** Fourth-order Butterworth high-pass run forwards and backwards (no phase shift). Removes rumble and Kokoro's low-frequency bias. */
export function highpass(audio: Float32Array, sr: number, hz = 70): Float32Array {
  const pad = Math.min(audio.length - 1, Math.round(0.25 * sr));
  if (pad < 1) return audio;
  // Odd reflection at both ends keeps the filter from ringing where the file starts and stops.
  let x: Float64Array = new Float64Array(audio.length + 2 * pad);
  for (let i = 0; i < pad; i++) {
    x[i] = 2 * audio[0] - audio[pad - i];
    x[pad + audio.length + i] = 2 * audio[audio.length - 1] - audio[audio.length - 2 - i];
  }
  x.set(audio, pad);
  const sections = [0.5411961, 1.3065630].map((q) => highpassSection(hz, q, sr));
  for (let pass = 0; pass < 2; pass++) {
    for (const s of sections) x = biquad(x, s);
    x.reverse();
  }
  return Float32Array.from(x.subarray(pad, pad + audio.length));
}

/** Integrated loudness in LUFS (ITU-R BS.1770: K-weighting, 400 ms blocks, absolute and relative gates). */
export function lufs(audio: Float32Array, sr: number): number | null {
  const block = Math.round(0.4 * sr);
  if (audio.length < block) return null;
  const k = biquad(biquad(Float64Array.from(audio), highShelf(1500, Math.SQRT1_2, 4, sr)), highpassSection(38, 0.5, sr));
  const powers: number[] = [];
  for (let start = 0; start + block <= k.length; start += Math.round(0.1 * sr)) {
    let sum = 0;
    for (let i = start; i < start + block; i++) sum += k[i] * k[i];
    powers.push(sum / block);
  }
  const loudness = (p: number) => -0.691 + 10 * Math.log10(p);
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const audible = powers.filter((p) => loudness(p) >= -70);
  if (!audible.length) return null;
  const gate = loudness(mean(audible)) - 10;
  const kept = audible.filter((p) => loudness(p) > gate);
  return kept.length ? loudness(mean(kept)) : null;
}

function percentile(sorted: Float64Array | number[], p: number): number {
  const at = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(at);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (at - lo);
}

/** Use a single gain per voice, preserving quiet lines and emphasis within each part.
 * Measure one segment at a time so alternating speakers don't require extra tracks. */
export function balanceVoices(audio: Float32Array, sr: number, segments: { start: number; end: number; voice: string }[]): void {
  if (new Set(segments.map((s) => s.voice)).size < 2) return;
  const levels = new Map<string, number[]>();
  for (const { voice, start, end } of segments) {
    const value = lufs(audio.subarray(Math.round(start * sr), Math.round(end * sr)), sr);
    if (value === null) continue;
    if (!levels.has(voice)) levels.set(voice, []);
    levels.get(voice)!.push(value);
  }
  if (levels.size < 2) return;
  const median = (values: number[]) => percentile(values.sort((a, b) => a - b), 50);
  const typical = new Map([...levels].map(([voice, values]) => [voice, median(values)]));
  const target = median([...typical.values()]);
  for (const { voice, start, end } of segments) {
    const db = Math.max(-6, Math.min(6, target - (typical.get(voice) ?? target)));
    const gain = 10 ** (db / 20);
    for (let i = Math.round(start * sr), stop = Math.round(end * sr); i < stop; i++) audio[i] *= gain;
  }
}

/**
 * Downward compression on 5 ms frame levels. The threshold sits `kneeDb` below the level the loudest 5% of
 * speech frames reach, so the same settings suit quiet and loud voices.
 */
export function compress(audio: Float32Array, sr: number, ratio = 2, kneeDb = 8, attackMs = 5, releaseMs = 120): { audio: Float32Array; maxReductionDb: number } {
  const n = Math.max(1, Math.floor(sr * 0.005));
  const frames = Math.floor(audio.length / n);
  if (frames < 10) return { audio, maxReductionDb: 0 };
  const level = new Float64Array(frames);
  let top = -Infinity;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * n; i < (f + 1) * n; i++) sum += audio[i] * audio[i];
    level[f] = 20 * Math.log10(Math.sqrt(sum / n) + 1e-9);
    top = Math.max(top, level[f]);
  }
  const speech = Array.from(level).filter((l) => l > top - 40).sort((a, b) => a - b);
  const threshold = percentile(speech, 95) - kneeDb;
  const attack = Math.exp(-5 / attackMs);
  const release = Math.exp(-5 / releaseMs);
  const gain = new Float64Array(frames);
  let current = 0;
  let deepest = 0;
  for (let f = 0; f < frames; f++) {
    const want = -Math.max(level[f] - threshold, 0) * (1 - 1 / ratio);
    const coef = want < current ? attack : release;
    current = coef * current + (1 - coef) * want;
    gain[f] = current;
    deepest = Math.min(deepest, current);
  }
  const out = new Float32Array(audio.length);
  for (let i = 0; i < audio.length; i++) {
    // gain is defined at frame centres and interpolated in between
    const pos = Math.min(Math.max((i - 0.5 * n) / n, 0), frames - 1);
    const f = Math.floor(pos);
    const g = gain[f] + (gain[Math.min(f + 1, frames - 1)] - gain[f]) * (pos - f);
    out[i] = audio[i] * 10 ** (g / 20);
  }
  return { audio: out, maxReductionDb: round(-deepest, 1) };
}

/** Look-ahead limiter: the gain needed at each peak is held across a short window and smoothed, so nothing exceeds the ceiling. */
export function limit(audio: Float32Array, sr: number, ceilingDbfs = -1, lookaheadMs = 3): { audio: Float32Array; limitedFraction: number } {
  const ceiling = 10 ** (ceilingDbfs / 20);
  const half = Math.floor((sr * lookaheadMs) / 1000);
  const n = audio.length;
  const need = new Float64Array(n);
  let limited = 0;
  for (let i = 0; i < n; i++) {
    need[i] = Math.min(1, ceiling / Math.max(Math.abs(audio[i]), 1e-9));
    if (need[i] < 1) limited++;
  }
  if (!limited) return { audio, limitedFraction: 0 };
  // sliding minimum over [i - half, i + half], then a sliding mean over the same window
  const held = new Float64Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < n + half; i++) {
    if (i < n) {
      while (tail > head && need[queue[tail - 1]] >= need[i]) tail--;
      queue[tail++] = i;
    }
    const centre = i - half;
    if (centre < 0) continue;
    while (queue[head] < centre - half) head++;
    held[centre] = need[queue[head]];
  }
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + held[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lo = i - half;
    const hi = i + half;
    // beyond the ends the first or last value repeats
    const sum = prefix[Math.min(hi, n - 1) + 1] - prefix[Math.max(lo, 0)] + Math.max(0, -lo) * held[0] + Math.max(0, hi - (n - 1)) * held[n - 1];
    out[i] = audio[i] * (sum / (2 * half + 1));
  }
  return { audio: out, limitedFraction: round(limited / n, 5) };
}

function gain(audio: Float32Array, db: number): Float32Array {
  const g = 10 ** (db / 20);
  return audio.map((v) => v * g);
}

export interface MasterReport {
  lufs_in: number | null;
  lufs_out: number | null;
  peak_out_dbfs: number;
  compression_max_db: number;
  limited_fraction: number;
}

/**
 * High-pass at 70 Hz, 2:1 compression, loudness to `targetLufs`, limit at -1 dBFS.
 * Raw Kokoro output sits between -31 and -21 LUFS depending on the voice; this puts every clip at the same level.
 */
export function master(audio: Float32Array, sr: number, targetLufs = -16): { audio: Float32Array; report: MasterReport } {
  const before = lufs(audio, sr);
  const squeezed = compress(highpass(audio, sr), sr);
  let x = squeezed.audio;
  let limitedFraction = 0;
  for (let pass = 0; pass < 2; pass++) {
    const now = lufs(x, sr);
    if (now === null) {
      x = limit(x, sr).audio; // too short to measure: only make sure nothing clips
      break;
    }
    const limited = limit(gain(x, targetLufs - now), sr);
    x = limited.audio;
    if (pass === 0) limitedFraction = limited.limitedFraction;
    if (!limited.limitedFraction) break; // the limiter removed nothing, so the target is already met
  }
  const after = lufs(x, sr);
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  return {
    audio: x,
    report: {
      lufs_in: before === null ? null : round(before, 1),
      lufs_out: after === null ? null : round(after, 1),
      peak_out_dbfs: round(toDb(peak), 1),
      compression_max_db: squeezed.maxReductionDb,
      limited_fraction: limitedFraction,
    },
  };
}

/** Raise the level of each (start, end) span in seconds by `gainDb`, with raised-cosine edges. */
export function emphasize(audio: Float32Array, sr: number, spans: [number, number][], gainDb: number, edgeMs = 40): Float32Array {
  const lift = new Float32Array(audio.length);
  const edge = Math.max(1, Math.floor((sr * edgeMs) / 1000));
  for (const [a, b] of spans) {
    const i0 = Math.max(0, Math.floor(a * sr) - edge);
    const i1 = Math.min(audio.length, Math.floor(b * sr) + edge);
    if (i1 - i0 < 2 * edge) continue;
    for (let i = i0; i < i1; i++) {
      const fromEdge = Math.min(i - i0, i1 - 1 - i);
      const shape = fromEdge >= edge ? 1 : 0.5 * (1 - Math.cos((Math.PI * fromEdge) / edge));
      lift[i] = Math.max(lift[i], shape * gainDb);
    }
  }
  return audio.map((v, i) => v * 10 ** (lift[i] / 20));
}
