// Delivery in numbers: pitch level, pitch range, pace, pauses and how sentences end.
//
// These turn "does it sound excited / confident / calm?" into something that can be compared between renders:
//   excited    higher pitch, wider pitch range, faster
//   confident  lower pitch, sentence endings that fall, steady pace
//   calm       narrow range, slow, long pauses
//
// Pitch is tracked with the autocorrelation method of Boersma (1993), "Accurate short-term analysis of the
// fundamental frequency and the harmonics-to-noise ratio of a sampled sound", using the parameter values
// Praat uses by default, so the numbers are comparable with Praat's (checked: medians agree within 0.1 Hz).
import { type TimedWord, round } from "./audio.ts";

const TIME_STEP = 0.01;
const MAX_CANDIDATES = 15;
const SILENCE_THRESHOLD = 0.03;
const VOICING_THRESHOLD = 0.45;
const OCTAVE_COST = 0.01;
const OCTAVE_JUMP_COST = 0.35;
const VOICED_UNVOICED_COST = 0.14;

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (-2 * Math.PI) / size;
    const stepRe = Math.cos(angle);
    const stepIm = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < size / 2; k++) {
        const a = start + k;
        const b = a + size / 2;
        const tRe = re[b] * wRe - im[b] * wIm;
        const tIm = re[b] * wIm + im[b] * wRe;
        re[b] = re[a] - tRe;
        im[b] = im[a] - tIm;
        re[a] += tRe;
        im[a] += tIm;
        const next = wRe * stepRe - wIm * stepIm;
        wIm = wRe * stepIm + wIm * stepRe;
        wRe = next;
      }
    }
  }
}

/** Autocorrelation of a zero-padded signal: the transform of its power spectrum. Returns the buffer `re`. */
function autocorrelate(re: Float64Array, im: Float64Array): Float64Array {
  im.fill(0);
  fft(re, im);
  for (let i = 0; i < re.length; i++) re[i] = re[i] * re[i] + im[i] * im[i];
  im.fill(0);
  fft(re, im);
  return re;
}

/** Value of `y` at a fractional index, by sinc interpolation over `depth` samples each side under a raised-cosine window. */
function sincAt(y: Float64Array, x: number, depth: number): number {
  const last = y.length - 1;
  if (x >= last) return y[last];
  if (x <= 0) return y[0];
  const left = Math.floor(x);
  if (x === left) return y[left];
  const right = left + 1;
  depth = Math.min(depth, right, last - left);
  if (depth < 2) return y[left] + (x - left) * (y[right] - y[left]);
  let sum = 0;
  for (const side of [-1, 1]) {
    const from = side < 0 ? left : right;
    const distance = side < 0 ? x - left : right - x;
    const span = depth - 1 + distance + 1; // from x to one past the farthest sample used
    let a = Math.PI * distance;
    let halfSin = 0.5 * Math.sin(a);
    let aa = a / span;
    const daa = Math.PI / span;
    for (let k = 0, i = from; k < depth; k++, i += side) {
      sum += y[i] * (halfSin / a) * (1 + Math.cos(aa));
      a += Math.PI;
      aa += daa;
      halfSin = -halfSin;
    }
  }
  return sum;
}

/** Brent's method: the x in [a, b] that maximizes f, and the maximum. */
function maximize(f: (x: number) => number, a: number, b: number, tolerance = 1e-10): [number, number] {
  const golden = (3 - Math.sqrt(5)) / 2;
  let x = a + golden * (b - a);
  let fx = -f(x);
  let [w, fw, v, fv] = [x, fx, x, fx];
  for (let iteration = 0; iteration < 60; iteration++) {
    const middle = (a + b) / 2;
    const tol = Math.sqrt(Number.EPSILON) * Math.abs(x) + tolerance / 3;
    if (Math.abs(x - middle) + (b - a) / 2 <= 2 * tol) break;
    let step = golden * (x < middle ? b - x : a - x);
    if (Math.abs(x - w) >= tol) {
      // try the vertex of the parabola through the three best points
      const t = (x - w) * (fx - fv);
      let q = (x - v) * (fx - fw);
      let p = (x - v) * q - (x - w) * t;
      q = 2 * (q - t);
      if (q > 0) p = -p;
      else q = -q;
      if (Math.abs(p) < Math.abs(step * q) && p > q * (a - x + 2 * tol) && p < q * (b - x - 2 * tol)) step = p / q;
    }
    if (Math.abs(step) < tol) step = step > 0 ? tol : -tol;
    const t = x + step;
    const ft = -f(t);
    if (ft <= fx) {
      if (t < x) b = x;
      else a = x;
      [v, fv, w, fw, x, fx] = [w, fw, x, fx, t, ft];
    } else {
      if (t < x) a = t;
      else b = t;
      if (ft <= fw || w === x) [v, fv, w, fw] = [w, fw, t, ft];
      else if (ft <= fv || v === x || v === w) [v, fv] = [t, ft];
    }
  }
  return [x, -fx];
}

interface Candidate {
  frequency: number; // 0 = unvoiced
  strength: number;
  lag: number;
}

/** One pass of pitch tracking. Returns frame times and F0 in Hz (0 where unvoiced). */
function track(audio: Float32Array, sr: number, floor: number, ceiling: number): { times: Float64Array; f0: Float64Array } {
  const empty = { times: new Float64Array(0), f0: new Float64Array(0) };
  const dx = 1 / sr;
  const duration = dx * audio.length;
  const windowSeconds = 3 / floor; // three periods of the lowest pitch
  if (duration < windowSeconds) return empty;
  const period = Math.floor(1 / dx / floor); // samples in the longest period
  const halfPeriod = Math.floor(period / 2) + 1;
  const halfWindow = Math.floor(Math.floor(windowSeconds / dx) / 2) - 1;
  const size = halfWindow * 2;
  const maxLag = Math.min(Math.floor(size / 3) + 2, size);
  const reach = Math.floor(size / 2); // lags the autocorrelation is kept for
  let fftSize = 1;
  while (fftSize < size * 1.5) fftSize *= 2;

  const hann = new Float64Array(size);
  for (let i = 0; i < size; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (size + 1));
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  re.set(hann);
  const windowAc = Float64Array.from(autocorrelate(re, im).subarray(0, reach + 1));
  for (let k = reach; k >= 0; k--) windowAc[k] /= windowAc[0];

  let mean = 0;
  for (const v of audio) mean += v;
  mean /= audio.length;
  let globalPeak = 0;
  for (const v of audio) globalPeak = Math.max(globalPeak, Math.abs(v - mean));

  const frames = Math.floor((duration - windowSeconds) / TIME_STEP) + 1;
  const firstTime = 0.5 * duration - 0.5 * frames * TIME_STEP + 0.5 * TIME_STEP;
  const times = Float64Array.from({ length: frames }, (_, i) => firstTime + i * TIME_STEP);
  const f0 = new Float64Array(frames);
  if (globalPeak === 0) return { times, f0 };

  const r = new Float64Array(2 * reach + 1); // normalized autocorrelation at lags -reach..reach
  const all: Candidate[][] = [];
  const intensity = new Float64Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    const left = Math.floor((times[frame] - 0.5 * dx) / dx);
    // local mean over one longest period to each side
    let localMean = 0;
    const meanFrom = Math.max(0, left + 1 - period);
    const meanTo = Math.min(audio.length - 1, left + period);
    for (let i = meanFrom; i <= meanTo; i++) localMean += audio[i];
    localMean /= meanTo - meanFrom + 1;

    const start = left + 1 - halfWindow;
    re.fill(0);
    for (let j = 0; j < size; j++) re[j] = ((audio[start + j] ?? 0) - localMean) * hann[j];
    let localPeak = 0;
    for (let j = Math.max(0, halfWindow - halfPeriod); j < Math.min(size, halfWindow + halfPeriod); j++) localPeak = Math.max(localPeak, Math.abs(re[j]));
    intensity[frame] = Math.min(1, localPeak / globalPeak);

    const candidates: Candidate[] = [{ frequency: 0, strength: 0, lag: 0 }];
    all.push(candidates);
    if (localPeak === 0) continue;
    const ac = autocorrelate(re, im);
    r[reach] = 1;
    for (let k = 1; k <= reach; k++) r[reach + k] = r[reach - k] = ac[k] / (ac[0] * windowAc[k]);

    // local maxima of the autocorrelation are the pitch candidates
    for (let k = 2; k < maxLag && k < reach; k++) {
      const [before, here, after] = [r[reach + k - 1], r[reach + k], r[reach + k + 1]];
      if (!(here > 0.5 * VOICING_THRESHOLD && here > before && here >= after)) continue;
      const slope = 0.5 * (after - before);
      const curvature = 2 * here - before - after;
      const frequency = 1 / dx / (k + slope / curvature);
      let strength = sincAt(r, 1 / dx / frequency + reach, 30);
      if (strength > 1) strength = 1 / strength; // short windows can overshoot: reflect around 1
      const candidate = { frequency, strength, lag: k };
      if (candidates.length < MAX_CANDIDATES) candidates.push(candidate);
      else {
        // replace the weakest so far, judged with a small bonus for higher frequencies
        const local = (c: Candidate) => c.strength - OCTAVE_COST * Math.log2(floor / c.frequency);
        let weakest = 1;
        for (let i = 2; i < candidates.length; i++) if (local(candidates[i]) < local(candidates[weakest])) weakest = i;
        if (local(candidate) > local(candidates[weakest])) candidates[weakest] = candidate;
      }
    }
    // refine each candidate: the true maximum of the interpolated autocorrelation near its lag
    for (const c of candidates.slice(1)) {
      const [x, y] = maximize((x) => sincAt(r, x, 70), c.lag + reach - 1, c.lag + reach + 1);
      c.frequency = 1 / dx / (x - reach);
      c.strength = y > 1 ? 1 / y : y;
    }
  }

  // The path through the candidates that is strongest overall, with costs for jumps in pitch and for
  // switching between voiced and unvoiced.
  const voiced = (c: Candidate) => c.frequency > 0 && c.frequency < ceiling;
  const score: Float64Array[] = [];
  const back: Int32Array[] = [];
  for (let frame = 0; frame < frames; frame++) {
    const candidates = all[frame];
    const unvoicedStrength = VOICING_THRESHOLD + Math.max(0, 2 - intensity[frame] / (SILENCE_THRESHOLD / (1 + VOICING_THRESHOLD)));
    const own = Float64Array.from(candidates, (c) => (voiced(c) ? c.strength - OCTAVE_COST * Math.log2(ceiling / c.frequency) : unvoicedStrength));
    const from = new Int32Array(candidates.length);
    if (frame > 0) {
      const previous = all[frame - 1];
      for (let j = 0; j < candidates.length; j++) {
        let best = -1e30;
        for (let i = 0; i < previous.length; i++) {
          const [a, b] = [voiced(previous[i]), voiced(candidates[j])];
          const cost = a && b ? OCTAVE_JUMP_COST * Math.abs(Math.log2(previous[i].frequency / candidates[j].frequency)) : a === b ? 0 : VOICED_UNVOICED_COST;
          const value = score[frame - 1][i] - cost + own[j];
          if (value > best) {
            best = value;
            from[j] = i;
          }
        }
        own[j] = best;
      }
    }
    score.push(own);
    back.push(from);
  }
  let place = 0;
  for (let j = 1; j < score[frames - 1].length; j++) if (score[frames - 1][j] > score[frames - 1][place]) place = j;
  for (let frame = frames - 1; frame >= 0; frame--) {
    const chosen = all[frame][place];
    f0[frame] = voiced(chosen) ? chosen.frequency : 0;
    place = back[frame][place];
  }
  return { times, f0 };
}

export function percentile(values: ArrayLike<number>, p: number): number {
  const sorted = Float64Array.from(values).sort();
  const at = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(at);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (at - lo);
}

/**
 * Two-pass pitch tracking: a wide first pass finds the speaker's range, the second tracks within it
 * (floor = 0.75 x first quartile, ceiling = 2 x third quartile: wide enough for expressive speech).
 */
export function pitchTrack(audio: Float32Array, sr: number): { times: Float64Array; f0: Float64Array } {
  const first = track(audio, sr, 60, 600).f0.filter((f) => f > 0);
  if (first.length < 5) return { times: new Float64Array(0), f0: new Float64Array(0) };
  return track(audio, sr, Math.max(50, 0.75 * percentile(first, 25)), Math.min(700, 2 * percentile(first, 75)));
}

export interface Delivery {
  f0_median_hz?: number;
  f0_p5_hz?: number;
  f0_p95_hz?: number;
  /** 5th to 95th percentile of pitch, in semitones: the main cue for liveliness. */
  f0_range_st?: number;
  voiced_fraction?: number;
  /** Words per minute from the first word to the last, pauses included. */
  words_per_min?: number;
  /** Words per minute with pauses of 0.2 s or more taken out. */
  articulation_wpm?: number;
  pause_count?: number;
  pause_mean_s?: number;
  pause_total_s?: number;
  /** Pitch of the last voiced 150 ms of each sentence relative to that sentence's median, averaged. Negative = endings fall. */
  final_fall_st?: number;
  final_fall_each_st?: number[];
}

const endsSentence = (word: string) => /[.!?]$/.test(word.replace(/["')”’]+$/, ""));

export function measure(audio: Float32Array, sr: number, words: TimedWord[] = []): Delivery {
  const out: Delivery = {};
  const { times, f0 } = pitchTrack(audio, sr);
  const voiced = f0.filter((f) => f > 0);
  if (voiced.length >= 5) {
    const [p5, median, p95] = [percentile(voiced, 5), percentile(voiced, 50), percentile(voiced, 95)];
    out.f0_median_hz = round(median, 1);
    out.f0_p5_hz = round(p5, 1);
    out.f0_p95_hz = round(p95, 1);
    out.f0_range_st = round(12 * Math.log2(p95 / p5), 2);
    out.voiced_fraction = round(voiced.length / f0.length, 3);
  }
  const timed = words.filter((w) => w.e > w.s);
  if (!timed.length) return out;
  const span = Math.max(timed[timed.length - 1].e - timed[0].s, 1e-6);
  const pauses = timed.slice(1).map((w, i) => w.s - timed[i].e).filter((gap) => gap >= 0.2);
  const pauseTotal = pauses.reduce((a, b) => a + b, 0);
  out.words_per_min = round((timed.length / span) * 60, 1);
  out.articulation_wpm = round((timed.length / Math.max(span - pauseTotal, 1e-6)) * 60, 1);
  out.pause_count = pauses.length;
  out.pause_mean_s = pauses.length ? round(pauseTotal / pauses.length, 3) : 0;
  out.pause_total_s = round(pauseTotal, 2);

  if (voiced.length >= 5) {
    const falls: number[] = [];
    let sentenceStart = timed[0].s;
    timed.forEach((w, i) => {
      if (!endsSentence(w.w) && i < timed.length - 1) return;
      const until = i + 1 < timed.length ? timed[i + 1].s : Infinity;
      const pitch: number[] = [];
      for (let k = 0; k < times.length; k++) if (times[k] >= sentenceStart && times[k] < until && f0[k] > 0) pitch.push(f0[k]);
      if (pitch.length >= 20) falls.push(12 * Math.log2(percentile(pitch.slice(-15), 50) / percentile(pitch, 50)));
      sentenceStart = until;
    });
    if (falls.length) {
      out.final_fall_st = round(falls.reduce((a, b) => a + b, 0) / falls.length, 2);
      out.final_fall_each_st = falls.map((f) => round(f, 1));
    }
  }
  return out;
}
