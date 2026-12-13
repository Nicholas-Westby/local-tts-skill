// Check a clip without listening to it: is it intact, does it say the script, are the times right,
// and how is it delivered? Nothing here judges naturalness: that still needs ears.
import { type SignalStats, type TimedWord, acousticOnsets, frameRms, refineWordEnds, round, signalStats } from "./audio.ts";
import { Recognizer } from "./asr.ts";
import { type G2P, createG2P } from "./g2p.ts";
import { timbreOf } from "./kokoro.ts";
import { parse, splitWords } from "./markup.ts";
import { highpass, lufs } from "./master.ts";
import { MODELS } from "./paths.ts";
import { type Score, describe } from "./personas.ts";
import { type Delivery, measure, percentile } from "./prosody.ts";
import type { Cue, FitRow, SegmentInfo } from "./render.ts";

export type Status = "pass" | "warn" | "fail" | "skipped";
export interface Check {
  name: string;
  status: Status;
  detail: string;
}
export interface WordError {
  type: "different" | "missing" | "extra";
  expected: string;
  heard: string;
  /** Index of the script word where the difference is (for "extra": the word it comes before). */
  word: number;
  /** When that word starts, if the clip has word times. */
  at_s?: number;
  /** Original zero-based index when checking a preflight sample. */
  source_word?: number;
  speaker?: string;
}
/** A script word and what the recogniser wrote for it. */
export interface Alike {
  expected: string;
  heard: string;
}
export interface Gap {
  before: string;
  at_s: number;
  placed_s: number;
  measured_s: number;
}
export interface Report {
  status: Status;
  checks: Check[];
  signal: SignalStats & { lufs: number | null };
  heard?: string;
  /** Share of the script's words the recogniser heard differently, missed or added. */
  wer?: number;
  errors?: WordError[];
  /** Words the recogniser spelled differently although they sound the same but for an unstressed vowel. */
  alike?: Alike[];
  /** Words given in phonemes, with what the recogniser wrote for them. */
  forced?: Alike[];
  /** Reported word starts against where the sound begins, for the words that follow a pause. */
  onsets?: { n: number; median_ms: number; within_50ms: number };
  pauses?: Gap[];
  delivery: Delivery;
  seconds: number;
}
/** What say.ts writes next to a WAV; every field is optional so any WAV can be checked against a text. */
export interface Sidecar {
  text?: string;
  script?: string;
  spoken?: string;
  cast?: unknown;
  preflight?: { ranges: { first_word: number; n_words: number }[] };
  voice?: string;
  persona?: string;
  /** Written by tune.ts: the targets the clip was tuned for. */
  targets?: string;
  words?: TimedWord[];
  cues?: Cue[];
  segments?: SegmentInfo[];
  fit?: FitRow[];
}

const VOWELS = new Set("AIOQWYaiuæɐɑɒɔəɛɜɪʊʌᵻᵊ");
const NOT_SOUNDS = /[ˈˌ]|[^\p{L}]/gu; // stress marks, spaces and punctuation in a phoneme string

interface SpokenWord {
  text: string;
  spelling: string;
  /** Phonemes without stress marks; the article's vowel is written as the schwa it sounds like ("a head" / "ahead"). */
  sounds: string;
  /** The same with every unstressed vowel replaced by one symbol; empty if the word carries no stress. */
  frame: string;
  /** Its sounds were given in the script as [word](/phonemes/). */
  forced: boolean;
  index: number;
}

async function spokenWords(g2p: G2P, text: string): Promise<SpokenWord[]> {
  const words: SpokenWord[] = [];
  let current = { text: "", phonemes: "", forced: false };
  const close = () => {
    const spelling = current.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const marked = current.phonemes.replace(/[^\p{L}ˈˌ]/gu, "").replace(/ː/g, "");
    const frame = /[ˈˌ]/.test(marked) ? Array.from(marked, (c, i) => (VOWELS.has(c) && !"ˈˌ".includes(marked[i - 1] ?? "") ? "_" : c)).join("").replace(NOT_SOUNDS, "") : "";
    if (spelling || marked) words.push({ text: current.text, spelling, sounds: marked.replace(NOT_SOUNDS, "").replace(/ɐ/g, "ə"), frame, forced: current.forced, index: words.length });
    current = { text: "", phonemes: "", forced: false };
  };
  for (const token of await g2p(text)) {
    current.text += token.text;
    if (token.rating !== null) current.phonemes += token.phonemes;
    if (token.rating === 5) current.forced = true;
    if (token.whitespace) close();
  }
  close();
  return words;
}

/**
 * Compare a script with what the recogniser heard. Two words are the same if they are spelled the same or the
 * synthesizer would pronounce them the same, so "24,000" matches "twenty-four thousand", "OK" matches "okay"
 * and "harbour" matches "harbor": the comparison is made in the engine's own phonemes.
 *
 * A recogniser writes down the likeliest words, so two kinds of difference say nothing about the audio and are
 * not counted: a sound doubled across a word boundary ("drink smarter" / "drinks smarter"), and a word that
 * differs only in an unstressed vowel ("HydraLoop" / "HydroLoop", "affect" / "effect"). The second kind is
 * returned in `alike`, because a made-up name is exactly where a person should still listen. A number written
 * in digits matches its spoken form with or without "and" ("four hundred and twelve" / "412").
 */
export async function compareText(g2p: G2P, expected: string, heard: string): Promise<{ wer: number; words: number; errors: WordError[]; alike: Alike[]; forced: Alike[] }> {
  const ref = await spokenWords(g2p, expected);
  const hyp = await spokenWords(g2p, heard);
  const same = (a: SpokenWord, b: SpokenWord) => (a.spelling !== "" && a.spelling === b.spelling) || (a.sounds !== "" && a.sounds === b.sounds);
  // Word-level edit distance from each position to the end, then a walk from the start that takes matches as
  // early as it can, so that words added at the end are reported together.
  const d = Array.from({ length: ref.length + 1 }, (_, i) => Int32Array.from({ length: hyp.length + 1 }, (_, j) => (i === ref.length ? hyp.length - j : j === hyp.length ? ref.length - i : 0)));
  for (let i = ref.length - 1; i >= 0; i--) {
    for (let j = hyp.length - 1; j >= 0; j--) d[i][j] = Math.min(d[i + 1][j] + 1, d[i][j + 1] + 1, d[i + 1][j + 1] + (same(ref[i], hyp[j]) ? 0 : 1));
  }
  interface Region {
    ref: SpokenWord[];
    hyp: SpokenWord[];
    /** The sounds of the matching words on either side. */
    before: string;
    after: string;
    /** Index of the script word the region starts at. */
    index: number;
  }
  const regions: Region[] = []; // each run of differences
  let open: Region | undefined;
  let last = "";
  const forced: Alike[] = [];
  for (let i = 0, j = 0; i < ref.length || j < hyp.length; ) {
    if (i < ref.length && j < hyp.length && same(ref[i], hyp[j]) && d[i][j] === d[i + 1][j + 1]) {
      if (ref[i].forced) forced.push({ expected: ref[i].text, heard: hyp[j].text });
      if (open) open.after = ref[i].sounds;
      open = undefined;
      last = ref[i].sounds;
      i++;
      j++;
      continue;
    }
    if (!open) regions.push((open = { ref: [], hyp: [], before: last, after: "", index: i }));
    if (i < ref.length && j < hyp.length && d[i][j] === d[i + 1][j + 1] + 1) open.ref.push(ref[i++]), open.hyp.push(hyp[j++]);
    else if (i < ref.length && d[i][j] === d[i + 1][j] + 1) open.ref.push(ref[i++]);
    else open.hyp.push(hyp[j++]);
  }
  const errors: WordError[] = [];
  const alike: Alike[] = [];
  let count = 0;
  const joined = (words: SpokenWord[], key: "spelling" | "sounds") => words.map((w) => w[key]).join("");
  const undoubled = (sounds: string) => sounds.replace(/(.)\1+/gu, "$1");
  const report = (expected: SpokenWord[], heard: SpokenWord[], word: number) => {
    count += Math.max(expected.length, heard.length);
    errors.push({ type: !heard.length ? "missing" : !expected.length ? "extra" : "different", expected: expected.map((w) => w.text).join(" "), heard: heard.map((w) => w.text).join(" "), word });
  };
  // A number the recogniser wrote in digits is read back in one fixed way: without the "and" a speaker may put
  // in it, and with "one" where a speaker may say "a" ("four hundred and twelve" / "412", "a hundred" / "100").
  const digits = (words: SpokenWord[]) => words.some((word) => /\d/.test(word.text));
  const one = (await spokenWords(g2p, "one"))[0]?.sounds ?? "";
  const asNumber = (words: SpokenWord[]) => words.filter((word) => word.spelling !== "and").map((word) => (word.spelling === "a" ? one : word.sounds)).join("");
  for (const region of regions) {
    // the same thing written differently: "set up" / "setup", "24,000" / "twenty-four thousand"
    if (joined(region.ref, "spelling") === joined(region.hyp, "spelling") || joined(region.ref, "sounds") === joined(region.hyp, "sounds")) continue;
    if ((digits(region.ref) || digits(region.hyp)) && asNumber(region.ref) === asNumber(region.hyp)) continue;
    if (region.ref.length !== region.hyp.length) {
      // a sound doubled where two words meet cannot be heard
      if (!region.ref.length || !region.hyp.length || undoubled(region.before + joined(region.ref, "sounds") + region.after) !== undoubled(region.before + joined(region.hyp, "sounds") + region.after)) report(region.ref, region.hyp, region.index);
      continue;
    }
    // word for word: each pair may still be the same to the ear
    region.ref.forEach((expected, k) => {
      const said = region.hyp[k];
      if (same(expected, said)) return;
      const between = (word: SpokenWord) => undoubled((region.ref[k - 1]?.sounds ?? region.before) + word.sounds + (region.ref[k + 1]?.sounds ?? region.after));
      if (between(expected) === between(said)) return; // "drink smarter" / "drinks smarter"
      if (expected.frame !== "" && expected.frame === said.frame) alike.push({ expected: expected.text, heard: said.text });
      else report([expected], [said], expected.index);
    });
  }
  return { wer: ref.length ? round(count / ref.length, 4) : 0, words: ref.length, errors, alike, forced };
}

/** The silence actually present at each segment boundary, against the silence that was placed there. */
export function measureGaps(audio: Float32Array, sr: number, segments: SegmentInfo[]): Gap[] {
  const hop = Math.floor(sr * 0.005);
  const rms = frameRms(audio, sr, 5);
  const loudest = rms.reduce((m, v) => Math.max(m, v), 0);
  if (!loudest) return [];
  const quiet = (i: number) => rms[i] < loudest * 0.01;
  return segments.slice(1).map((next, k) => {
    const previous = segments[k];
    const middle = Math.min(rms.length - 1, Math.floor((((previous.end + next.start) / 2) * sr) / hop));
    let [a, b] = [middle, middle];
    if (quiet(middle)) {
      while (a > 0 && quiet(a - 1)) a--;
      while (b < rms.length && quiet(b)) b++;
    }
    return { before: next.text.slice(0, 32), at_s: previous.end, placed_s: round(next.start - previous.end, 3), measured_s: round(((b - a) * hop) / sr, 3) };
  });
}

/**
 * Reported word starts against the audio itself, for the words that follow silence (there the moment the
 * sound begins is unambiguous). Seconds; positive = the reported start is late.
 */
export function onsetErrors(audio: Float32Array, sr: number, words: TimedWord[]): number[] {
  return acousticOnsets(highpass(audio, sr), sr, words).flatMap((onset, i) => (onset === undefined ? [] : [words[i].s - onset]));
}

const ORDER: Record<Status, number> = { skipped: -1, pass: 0, warn: 1, fail: 2 };

/**
 * Verify one clip.
 * `text` is what it should say; `sidecar` adds word times, segments and cues when the clip came from say.ts.
 * `recognise: false` skips the speech recogniser (the slowest step).
 */
export async function verify(audio: Float32Array, sr: number, text: string, sidecar: Sidecar = {}, options: { recognise?: boolean; threads?: number } = {}): Promise<Report> {
  const started = performance.now();
  const signal = { ...signalStats(audio, sr), lufs: null as number | null };
  const loudness = lufs(audio, sr);
  signal.lufs = loudness === null ? null : round(loudness, 2);
  const checks: Check[] = [];
  const check = (name: string, status: Status, detail: string) => checks.push({ name, status, detail });
  const report: Report = { status: "pass", checks, signal, delivery: {}, seconds: 0 };
  const g2p = await createG2P({ british: timbreOf(sidecar.voice ?? "").startsWith("b"), dataDir: MODELS });
  const words = refineWordEnds(audio, sr, sidecar.words ?? []); // a no-op for clips from say.ts, which stores refined ends

  // 1. Does it say the script?
  if (options.recognise === false) check("words", "skipped", "speech recogniser not run");
  else {
    report.heard = await (await Recognizer.load(options.threads)).transcribe(audio, sr);
    const compared = await compareText(g2p, text, report.heard);
    report.wer = compared.wer;
    report.errors = compared.errors;
    report.alike = compared.alike;
    report.forced = compared.forced;
    // With word times for every word of the text, a difference can be pointed at.
    if (words.length && words.length === compared.words) {
      for (const error of compared.errors) {
        const i = Math.min(error.word, words.length - 1);
        error.at_s = words[i].s;
        if (sidecar.cast) error.speaker = sidecar.segments?.find((s) => i >= s.first_word && i < s.first_word + s.n_words)?.speaker;
        // Samples concatenate excerpts that can be minutes apart in the source script.
        let offset = i;
        for (const range of sidecar.preflight?.ranges ?? []) {
          if (offset < range.n_words) {
            error.source_word = range.first_word + offset;
            break;
          }
          offset -= range.n_words;
        }
      }
    }
    const bare = (word: string) => word.replace(/[.,;:!?]+$/, "");
    const pairs = (list: Alike[]) => list.slice(0, 4).map((a) => `"${bare(a.expected)}" as "${bare(a.heard)}"`).join(", ");
    const forced = compared.forced.filter((a) => bare(a.expected).toLowerCase() !== bare(a.heard).toLowerCase()); // "3" heard as "3" says nothing
    const listing = compared.errors.slice(0, 6).map((e) => {
      const issue = e.type === "missing" ? `missing "${e.expected}"` : e.type === "extra" ? `extra "${e.heard}"` : `"${e.expected}" heard as "${e.heard}"`;
      const time = e.at_s === undefined ? "" : ` at ${e.at_s.toFixed(1)} s`;
      const source = e.source_word === undefined ? "" : ` (source word ${e.source_word + 1})`;
      return (e.speaker ? e.speaker + ": " : "") + issue + time + source;
    });
    const notes =
      (compared.alike.length ? `; written differently but sounding alike: ${pairs(compared.alike)} (a person should confirm)` : "") +
      (forced.length ? `; said as a link or a rule gives them, and heard that way: ${pairs(forced).replaceAll('" as "', '" heard as "')}` : "");
    if (!compared.errors.length) check("words", "pass", `the recogniser heard all ${compared.words} words of the script${notes}`);
    else {
      check("words", compared.wer <= 0.1 ? "warn" : "fail", `${compared.errors.length} difference${compared.errors.length > 1 ? "s" : ""} in ${compared.words} words: ${listing.join("; ")}${notes}`);
      check("heard", "skipped", report.heard);
    }
  }

  // 2. Are the word times right? After a pause, the moment a word's sound begins is unambiguous in the signal.
  const errors = onsetErrors(audio, sr, words).map((e) => e * 1000);
  if (errors.length >= 3) {
    const median = percentile(errors, 50);
    const near = errors.filter((e) => Math.abs(e) <= 50).length;
    report.onsets = { n: errors.length, median_ms: round(median, 1), within_50ms: near };
    const ok = Math.abs(median) <= 30 && near >= 0.75 * errors.length;
    check("word times", ok ? "pass" : "warn", `${near} of ${errors.length} word starts after a pause are within 50 ms of where the sound begins (median ${median >= 0 ? "+" : ""}${median.toFixed(0)} ms)${ok ? "" : ": do these times belong to this audio?"}`);
  }
  for (const cue of sidecar.cues ?? []) {
    if (cue.target === undefined) continue;
    const miss = (cue.t - cue.target) * 1000;
    check("timeline", Math.abs(miss) <= 50 ? "pass" : "warn", `"${words[cue.word ?? 0]?.w ?? ""}" was to start at ${cue.target} s and starts at ${cue.t} s (${miss >= 0 ? "+" : ""}${miss.toFixed(0)} ms)`);
  }
  for (const row of sidecar.fit ?? []) if (!row.fits) check("timeline", "warn", `"${row.text.slice(0, 40)}" does not fit before the next mark, even at rate x${row.rate}`);

  // 3. Is the signal intact?
  check("clipping", !signal.clipped_samples ? "pass" : signal.clipped_samples < 0.001 * audio.length ? "warn" : "fail", signal.clipped_samples ? `${signal.clipped_samples} samples at full scale` : "no clipped samples");
  if (signal.lufs !== null) {
    const ok = signal.lufs >= -24 && signal.lufs <= -12;
    check("loudness", ok ? "pass" : "warn", `${signal.lufs.toFixed(1)} LUFS${ok ? "" : " (outside -24 to -12: master it before publishing)"}`);
  }
  check("ending", signal.trailing_silence_s < 0.03 ? "warn" : "pass", signal.trailing_silence_s < 0.03 ? "the audio ends without any silence: possibly cut off" : `${signal.trailing_silence_s} s of silence after the last sound`);

  // 4. Did the pauses the script asked for end up in the audio? A long silence is a stall unless the script put it there.
  const gaps = (sidecar.segments?.length ?? 0) > 1 ? measureGaps(audio, sr, sidecar.segments!) : [];
  if (gaps.length) {
    report.pauses = gaps;
    const off = gaps.filter((g) => g.measured_s < g.placed_s - 0.01 || g.measured_s > g.placed_s + 0.12);
    const listing = gaps.slice(0, 8).map((g) => `${g.placed_s.toFixed(2)} -> ${g.measured_s.toFixed(2)}`).join(", ") + (gaps.length > 8 ? " ..." : "");
    check("pauses", off.length ? "warn" : "pass", `${gaps.length} placed, seconds asked -> seconds of silence measured: ${listing}`);
  }
  const longestPlaced = gaps.reduce((m, g) => Math.max(m, g.measured_s), 0);
  if (signal.longest_internal_pause_s > Math.max(1.5, longestPlaced + 0.15)) check("stalls", "warn", `${signal.longest_internal_pause_s} s of silence inside the speech that the script did not ask for`);

  // A long silence where the script has no punctuation and no directive breaks a phrase in two. The model's own
  // pauses inside a phrase stayed under 0.46 s at normal pace and reached 0.54 s with the slowest persona, and
  // a pause placed after a sentence is 0.75 s or more: 0.6 s tells them apart. Only the script's own breaks are
  // let through (a directive, the end of a line): a pause placed between sentences has to follow one.
  if (words.length > 1) {
    let boundaries = new Set((sidecar.segments ?? []).map((segment) => segment.first_word - 1));
    if (sidecar.script !== undefined && !sidecar.cast && !sidecar.preflight) {
      const asked = new Set<number>();
      let n = 0;
      for (const segment of parse(sidecar.script).segments) for (const line of segment.text.split("\n")) asked.add((n += splitWords(line).length) - 1);
      if (n === words.length) boundaries = asked;
    }
    const broken = words.slice(0, -1).flatMap((word, i) => {
      const silent = words[i + 1].s - word.e;
      return silent >= 0.6 && word.e > word.s && /[\p{L}\p{N}]["'”’)\]]*$/u.test(word.w) && !boundaries.has(i) ? [`${silent.toFixed(2)} s after "${word.w}" at ${word.e.toFixed(1)} s`] : [];
    });
    check("phrasing", broken.length ? "warn" : "pass", broken.length ? `silence where the script has no punctuation: ${broken.slice(0, 4).join("; ")}${broken.length > 4 ? ` and ${broken.length - 4} more` : ""}` : "no pause of 0.6 s or more inside a phrase");
  }

  // 5. Is the amount of speech plausible for the text? Catches truncated, looping and stalled output without the recogniser.
  let syllables = 0;
  for (const token of await g2p(text)) for (const c of token.phonemes) if (VOWELS.has(c)) syllables++;
  report.delivery = measure(audio, sr, words);
  const timed = words.filter((w) => w.e > w.s);
  const speaking = timed.length
    ? timed[timed.length - 1].e - timed[0].s - (report.delivery.pause_total_s ?? 0)
    : signal.duration_s - signal.leading_silence_s - signal.trailing_silence_s;
  const rate = syllables / Math.max(speaking, 1e-6);
  if (syllables >= 4) check("speech rate", rate >= 2 && rate <= 9 ? "pass" : "fail", `${syllables} syllables in ${speaking.toFixed(1)} s of speech = ${rate.toFixed(1)} per second${rate >= 2 && rate <= 9 ? "" : " (outside 2 to 9: truncated, looping or stalled?)"}`);

  report.status = checks.reduce<Status>((worst, c) => (ORDER[c.status] > ORDER[worst] ? c.status : worst), "pass");
  report.seconds = round((performance.now() - started) / 1000, 2);
  return report;
}

/** The report as lines of text: one per check, then the delivery, then the targets if any. */
export function describeReport(label: string, report: Report, scored?: Score): string[] {
  const mark = { pass: "ok  ", warn: "WARN", fail: "FAIL", skipped: "--  " };
  const { signal, delivery } = report;
  const show = (value: number | undefined, unit: string) => (value === undefined ? "not measured" : `${value} ${unit}`);
  const lines = [
    `${label}: ${report.status.toUpperCase()}${scored && scored.met < scored.of ? `, ${scored.of - scored.met} of ${scored.of} delivery targets missed` : ""}   ${signal.duration_s} s, ${signal.lufs ?? "?"} LUFS, peak ${signal.peak_dbfs} dBFS   (checked in ${report.seconds} s)`,
    ...report.checks.map((c) => `  ${mark[c.status]} ${c.name.padEnd(12)} ${c.detail}`),
    `  delivery: pitch ${show(delivery.f0_median_hz, "Hz")}, pitch range ${show(delivery.f0_range_st, "st")}, ` +
      (delivery.words_per_min === undefined
        ? "pace, pauses and sentence endings not measured (they need word times: a clip made by say.ts)"
        : `pace ${delivery.words_per_min} wpm (${show(delivery.articulation_wpm, "wpm")} without pauses), ${delivery.pause_count ?? 0} pauses (silences of 0.2 s or more) averaging ${delivery.pause_mean_s ?? 0} s, sentence endings ${show(delivery.final_fall_st, "st")}`),
  ];
  if (scored) {
    lines.push(`  targets for ${scored.label}: ${scored.met} of ${scored.of} met`);
    for (const row of scored.rows) lines.push(`    ${row.met ? "ok  " : "MISS"} ${row.name.padEnd(16)} ${row.value ?? "not measured"} ${row.unit.padEnd(4)} (target ${describe(row)})`);
  }
  return lines;
}
