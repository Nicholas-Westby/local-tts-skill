// Mono audio as Float32Array in [-1, 1]: WAV files, silence handling, resampling, basic measurements.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Match the extension consistently when locating a clip's companion files. */
export const WAV_SUFFIX = /\.wav$/i;

/** A word with its start and end in seconds; the shape used in every sidecar file. */
export interface TimedWord {
  w: string;
  s: number;
  e: number;
}

export function readWav(path: string): { audio: Float32Array; sampleRate: number } {
  const b = readFileSync(path);
  if (b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WAVE") throw new Error(`${path} is not a WAV file`);
  let fmt: { format: number; channels: number; rate: number; bytes: number } | undefined;
  for (let p = 12; p + 8 <= b.length; ) {
    const id = b.toString("latin1", p, p + 4);
    const size = b.readUInt32LE(p + 4);
    const body = p + 8;
    if (id === "fmt ") {
      let format = b.readUInt16LE(body);
      if (format === 0xfffe) format = b.readUInt16LE(body + 24); // extensible: the real format starts the sub-format GUID
      fmt = { format, channels: b.readUInt16LE(body + 2), rate: b.readUInt32LE(body + 4), bytes: b.readUInt16LE(body + 14) / 8 };
    } else if (id === "data") {
      if (!fmt) throw new Error(`${path}: data chunk before fmt chunk`);
      const { format, channels, bytes } = fmt;
      if (format !== 1 && format !== 3) throw new Error(`${path}: unsupported WAV encoding ${format} (need PCM or float)`);
      const frames = Math.floor(Math.min(size, b.length - body) / (bytes * channels));
      const audio = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) {
          const o = body + (i * channels + c) * bytes;
          if (format === 3) sum += bytes === 8 ? b.readDoubleLE(o) : b.readFloatLE(o);
          else if (bytes === 1) sum += (b[o] - 128) / 128;
          else sum += b.readIntLE(o, bytes) / 2 ** (8 * bytes - 1);
        }
        audio[i] = sum / channels;
      }
      return { audio, sampleRate: fmt.rate };
    }
    p = body + size + (size & 1);
  }
  throw new Error(`${path} has no audio data`);
}

/** 16-bit PCM mono. Every timestamp this toolkit reports refers to the WAV it wrote. */
export function writeWav(path: string, audio: Float32Array, sampleRate: number): void {
  const b = Buffer.alloc(44 + audio.length * 2);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(36 + audio.length * 2, 4);
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(sampleRate, 24);
  b.writeUInt32LE(sampleRate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(audio.length * 2, 40);
  for (let i = 0; i < audio.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, audio[i])) * 32767), 44 + i * 2);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, b);
}

export const silence = (seconds: number, sr: number): Float32Array => new Float32Array(Math.max(0, Math.round(seconds * sr)));

export function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export const toDb = (x: number): number => 20 * Math.log10(Math.max(x, 1e-12));

/** RMS of consecutive, non-overlapping frames. */
export function frameRms(audio: Float32Array, sr: number, frameMs = 10): Float32Array {
  // A frame is not always a whole number of samples (5 ms at 22.05 kHz is 110.25), so each edge is rounded by
  // itself: frame f then starts exactly f * frameMs into the audio at any sample rate.
  const step = Math.max(1, (sr * frameMs) / 1000);
  const out = new Float32Array(Math.floor(audio.length / step));
  for (let f = 0; f < out.length; f++) {
    const start = Math.round(f * step);
    const end = Math.round((f + 1) * step);
    let sum = 0;
    for (let i = start; i < end; i++) sum += audio[i] * audio[i];
    out[f] = Math.sqrt(sum / (end - start));
  }
  return out;
}

/**
 * The longest silence between two neighbouring words, in seconds, measured in the audio (40 dB under its
 * loudest 5 ms). The model's own end of a word before a pause is late (it counts the pause as part of the
 * word), so the search starts where that word starts.
 */
export function silenceBetween(audio: Float32Array, sr: number, before: TimedWord, after: TimedWord, loudest?: number): number {
  const hop = Math.floor(sr * 0.005);
  const from = Math.max(0, Math.floor((before.s * sr) / hop) * hop);
  const to = Math.min(audio.length, Math.ceil(((after.s + 0.05) * sr) / hop) * hop);
  if (to - from < hop) return 0;
  const floor = (loudest ?? frameRms(audio, sr, 5).reduce((m, v) => Math.max(m, v), 0)) * 0.01;
  let best = 0;
  let run = 0;
  for (const level of frameRms(audio.subarray(from, to), sr, 5)) {
    run = level < floor ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best * 0.005;
}

export const median = (values: number[]): number | undefined => {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
};

/** Remove leading and trailing silence, keeping `padMs` of the original on each side. `cut` = samples removed at the start. */
export function trimSilence(audio: Float32Array, sr: number, thresholdDb = -42, padMs = 15): { audio: Float32Array; cut: number } {
  const rms = frameRms(audio, sr, 5);
  const top = rms.reduce((m, v) => Math.max(m, v), 0);
  if (top <= 0) return { audio, cut: 0 };
  const threshold = top * 10 ** (thresholdDb / 20);
  let first = 0;
  let last = rms.length - 1;
  while (rms[first] < threshold) first++;
  while (rms[last] < threshold) last--;
  const n = Math.floor((sr * 5) / 1000);
  const pad = Math.floor((sr * padMs) / 1000);
  const start = Math.max(0, first * n - pad);
  const end = Math.min(audio.length, (last + 1) * n + pad);
  return { audio: audio.subarray(start, end), cut: start };
}

/** A copy with a short linear fade at both ends, so joined pieces never click. */
export function fadeEdges(audio: Float32Array, sr: number, ms = 4): Float32Array {
  const n = Math.min(Math.floor((sr * ms) / 1000), Math.floor(audio.length / 2));
  const out = Float32Array.from(audio);
  for (let i = 0; i < n; i++) {
    const g = n > 1 ? i / (n - 1) : 1;
    out[i] *= g;
    out[out.length - 1 - i] *= g;
  }
  return out;
}

/** Band-limited resampling (Hann-windowed sinc, 16 zero crossings a side). Used to feed 16 kHz models. */
export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  const ratio = to / from;
  const cutoff = Math.min(1, ratio) * 0.94; // as a fraction of the input Nyquist frequency
  const half = Math.ceil(16 / Math.min(1, ratio));
  const out = new Float32Array(Math.floor(x.length * ratio));
  for (let j = 0; j < out.length; j++) {
    const t = j / ratio;
    const lo = Math.max(0, Math.ceil(t - half));
    const hi = Math.min(x.length - 1, Math.floor(t + half));
    let sum = 0;
    for (let i = lo; i <= hi; i++) {
      const d = t - i;
      const a = Math.PI * cutoff * d;
      sum += x[i] * (d === 0 ? 1 : Math.sin(a) / a) * (0.5 + 0.5 * Math.cos((Math.PI * d) / half));
    }
    out[j] = sum * cutoff;
  }
  return out;
}

/**
 * Pull each word's end back to where its sound stops. Timings from the model's durations give the pause
 * after a word to the word itself; for captions, cuts and pause measurements the acoustic end is what matters.
 */
export function refineWordEnds(audio: Float32Array, sr: number, words: TimedWord[], relDb = -35): TimedWord[] {
  const rms = frameRms(audio, sr, 5);
  const threshold = rms.reduce((m, v) => Math.max(m, v), 0) * 10 ** (relDb / 20);
  if (threshold <= 0) return words;
  return words.map((w) => {
    if (!(w.e > w.s)) return w;
    const a = Math.floor(w.s / 0.005);
    let b = Math.min(Math.ceil(w.e / 0.005), rms.length);
    while (b > a && rms[b - 1] <= threshold) b--;
    if (b === a) return w;
    const acousticEnd = b * 0.005;
    return acousticEnd < w.e - 0.03 ? { ...w, e: round(Math.max(acousticEnd, w.s + 0.02), 3) } : w;
  });
}

/**
 * Where the sound of each word begins, for the words that follow silence; undefined for the rest.
 * After silence the onset is unambiguous in the signal: the first 5 ms frame above `relDb` (relative to the
 * loudest frame) that comes after the start of the audio, or after `minQuietS` of quiet and is followed by
 * 100 ms of sound (which rules out the release of a consonant held before a pause). Each onset goes to the
 * word whose reported start is nearest, if within `reachS`. Pass audio with rumble removed (highpass in master.ts).
 */
export function acousticOnsets(audio: Float32Array, sr: number, words: TimedWord[], reachS = 0.25, minQuietS = 0.1, relDb = -30): (number | undefined)[] {
  const rms = frameRms(audio, sr, 5);
  const frame = Math.max(1, Math.floor(sr * 0.005)) / sr; // seconds
  const threshold = rms.reduce((m, v) => Math.max(m, v), 0) * 10 ** (relDb / 20);
  const onsets: (number | undefined)[] = words.map(() => undefined);
  if (threshold <= 0) return onsets;
  for (let k = 1, quiet = rms[0] <= threshold ? 1 : 0; k < rms.length; k++) {
    const loud = rms[k] > threshold;
    let sustained = quiet === k; // silent since the audio began: whatever comes first is the first word
    if (loud && !sustained && quiet >= minQuietS / frame) {
      sustained = true;
      for (let j = k + 1, gap = 0; j < Math.min(rms.length, k + Math.round(0.1 / frame)) && sustained; j++) {
        gap = rms[j] <= threshold ? gap + 1 : 0;
        sustained = gap < 4;
      }
    }
    if (loud && quiet > 0 && sustained) {
      const t = k * frame;
      let nearest = -1;
      words.forEach((w, i) => {
        if (w.e > w.s && (nearest < 0 || Math.abs(w.s - t) < Math.abs(words[nearest].s - t))) nearest = i;
      });
      const distance = nearest < 0 ? Infinity : Math.abs(words[nearest].s - t);
      if (distance <= reachS && (onsets[nearest] === undefined || distance < Math.abs(words[nearest].s - onsets[nearest]!))) onsets[nearest] = t;
    }
    quiet = loud ? 0 : quiet + 1;
  }
  return onsets;
}

export const round = (x: number, digits: number): number => Math.round(x * 10 ** digits) / 10 ** digits;

export interface SignalStats {
  sample_rate: number;
  duration_s: number;
  peak_dbfs: number;
  rms_dbfs: number;
  clipped_samples: number;
  dc_offset: number;
  leading_silence_s: number;
  trailing_silence_s: number;
  longest_internal_pause_s: number;
}

/** Cheap checks that catch broken output without listening. */
export function signalStats(audio: Float32Array, sr: number): SignalStats {
  let peak = 0;
  let sumSquares = 0;
  let sum = 0;
  let clipped = 0;
  let run = 0;
  for (const v of audio) {
    const a = Math.abs(v);
    peak = Math.max(peak, a);
    sumSquares += v * v;
    sum += v;
    run = a >= 0.999 ? run + 1 : 0; // clipping = flat tops: three or more consecutive samples at full scale
    if (run >= 3) clipped++;
  }
  const n = Math.max(audio.length, 1);
  const rms = frameRms(audio, sr, 10);
  const threshold = rms.reduce((m, v) => Math.max(m, v), 0) * 10 ** (-40 / 20);
  let first = 0;
  let last = rms.length - 1;
  while (first < rms.length && rms[first] < threshold) first++;
  while (last >= 0 && rms[last] < threshold) last--;
  let longest = 0;
  for (let i = first, quiet = 0; i <= last; i++) {
    quiet = rms[i] < threshold ? quiet + 1 : 0;
    longest = Math.max(longest, quiet);
  }
  return {
    sample_rate: sr,
    duration_s: round(audio.length / sr, 3),
    peak_dbfs: round(toDb(peak), 2),
    rms_dbfs: round(toDb(Math.sqrt(sumSquares / n)), 2),
    clipped_samples: clipped,
    dc_offset: round(sum / n, 5),
    leading_silence_s: round(first * 0.01, 2),
    trailing_silence_s: round(Math.max(0, rms.length - 1 - last) * 0.01, 2),
    longest_internal_pause_s: round(longest * 0.01, 2),
  };
}
