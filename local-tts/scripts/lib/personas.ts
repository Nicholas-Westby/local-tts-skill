// A persona is two things: targets (measurable ranges that define the delivery) and presets (voice settings
// that were measured to meet them). The thresholds are a working definition, not a standard: confident speech
// is lower, steady and ends sentences on falling pitch; excited speech is higher, faster and moves more in
// pitch; calm narration is slow and level with room between sentences.
//
// Every preset below met all four of its targets on a script of its kind. Nobody has listened to them:
// they are starting points to audition.

export type Metric = "f0_median_hz" | "f0_range_st" | "words_per_min" | "pause_mean_s" | "final_fall_st";

export interface Target {
  key: Metric;
  name: string;
  unit: string;
  lo: number | null;
  hi: number | null;
  why: string;
}
export interface TargetSet {
  label: string;
  who: string;
  targets: Target[];
}
export type Pacing = "steady" | "teaching" | "conversational";
export interface Preset {
  targets: string;
  about: string;
  voice: string;
  /** Silence between segments, in seconds. */
  gap?: number;
  /** Synthesize sentence by sentence so the gap applies between sentences. */
  splitSentences?: boolean;
  pacing?: Pacing;
}

const METRICS: Record<string, { key: Metric; name: string; unit: string }> = {
  pitch: { key: "f0_median_hz", name: "pitch", unit: "Hz" },
  range: { key: "f0_range_st", name: "pitch range", unit: "st" },
  pace: { key: "words_per_min", name: "pace", unit: "wpm" },
  pauses: { key: "pause_mean_s", name: "pauses", unit: "s" },
  fall: { key: "final_fall_st", name: "sentence endings", unit: "st" },
};
const target = (metric: keyof typeof METRICS, lo: number | null, hi: number | null, why: string): Target => ({ ...METRICS[metric], lo, hi, why });

export const TARGETS: Record<string, TargetSet> = {
  "patient-teacher": {
    label: "Patient teacher",
    who: "A teacher with room to think after each question",
    targets: [
      target("pace", 125, 165, "time to follow each step"),
      target("pauses", 0.45, 1.1, "space for an answer without losing the thread"),
      target("pitch", 155, 205, "a warm midrange"),
      target("range", 8, 15, "enough movement to distinguish questions from answers"),
    ],
  },
  "curious-host": {
    label: "Curious host",
    who: "A lively interviewer asking short, direct questions",
    targets: [
      target("pace", 160, 205, "keeps an interview moving"),
      target("pitch", 105, 145, "a conversational male register"),
      target("range", 11, 18, "expressive questions and reactions"),
      target("pauses", 0.2, 0.65, "quick handoffs"),
    ],
  },
  "documentary-guide": {
    label: "Documentary guide",
    who: "A British guide drawing attention to details in a scene",
    targets: [
      target("pace", 145, 180, "an unhurried walk through a scene"),
      target("pitch", 155, 195, "a clear middle register"),
      target("range", 6, 12, "subtle variation"),
      target("fall", null, -0.5, "settled endings for observations"),
    ],
  },
  "excited-explainer": {
    label: "Excited explainer",
    who: "An excited man giving an overview of something technical",
    targets: [
      target("range", 14, null, "more pitch movement reads as animated"),
      target("pace", 190, 225, "quick, but slow enough to follow"),
      target("pitch", 130, 170, "raised above a neutral male voice (105 to 125 Hz)"),
      target("fall", null, -2, "endings come down: enthusiasm, not uptalk"),
    ],
  },
  "confident-presenter": {
    label: "Confident presenter",
    who: "A confident woman introducing a new product",
    targets: [
      target("fall", null, -2.5, "falling endings signal certainty"),
      target("pitch", 140, 185, "lower than the default female voice (196 Hz)"),
      target("pace", 160, 190, "steady and unhurried"),
      target("range", 10.5, 15, "expressive but controlled"),
    ],
  },
  "calm-narrator": {
    label: "Calm narrator",
    who: "A calm narrator setting a scene",
    targets: [
      target("pace", 125, 160, "audiobook pace or slower"),
      target("range", null, 9, "level, even delivery"),
      target("pauses", 0.5, null, "room to breathe between sentences"),
      target("fall", null, 0.5, "no rising, questioning endings"),
    ],
  },
  "warm-storyteller": {
    label: "Warm storyteller",
    who: "A warm storyteller reading a bedtime story",
    targets: [
      target("range", 12, null, "a story needs pitch movement, even when it is slow"),
      target("pace", 120, 155, "slower than audiobook pace"),
      target("pauses", 0.5, null, "time for each picture to form"),
      target("fall", null, -1, "sentences settle instead of asking"),
    ],
  },
  "brisk-announcer": {
    label: "Brisk announcer",
    who: "A brisk announcer reading a service update",
    targets: [
      target("pace", 195, 230, "information delivered quickly"),
      target("range", 7, 11, "businesslike: some movement, not animated"),
      target("pitch", 95, 125, "a neutral male pitch, not raised"),
      target("fall", null, -2.5, "each item closes firmly"),
    ],
  },
};

export const PERSONAS: Record<string, Preset> = {
  "patient-teacher": {
    targets: "patient-teacher",
    about: "af_heart with a little af_bella, a measured pace and longer beats after questions and new ideas",
    voice: "timbre=af_heart*0.75+af_bella*0.25;pitch=-0.45;range=+1.1;pace=-2.45;fall=-1",
    pacing: "teaching",
    gap: 0.70,
  },
  "curious-host": {
    targets: "curious-host",
    about: "am_michael blended with am_fenrir for a quick, expressive back and forth",
    voice: "timbre=am_michael*0.55+am_fenrir*0.45;range=+0.8;pace=-2.25",
    pacing: "conversational",
    gap: 0.39,
  },
  "documentary-guide": {
    targets: "documentary-guide",
    about: "bf_emma with a little more pitch movement and time to take in each observation",
    voice: "timbre=bf_emma;pace=-1.7;range=+1.25;fall=-0.6",
    gap: 0.62,
    splitSentences: true,
  },
  "excited-explainer": {
    targets: "excited-explainer",
    about: "am_fenrir, the liveliest male voice, with intonation widened two steps and pitch raised slightly",
    voice: "timbre=am_fenrir;range=+2;pitch=+0.3",
    gap: 0.22,
  },
  "excited-explainer-michael": {
    targets: "excited-explainer",
    about: "the calmer am_michael made excitable with sliders alone: a second timbre",
    voice: "timbre=am_michael;range=+3;pace=+1.5;pitch=+0.5;fall=-1",
    gap: 0.22,
  },
  "confident-presenter": {
    targets: "confident-presenter",
    about: "af_heart lowered, with endings that fall and a wider range",
    voice: "timbre=af_heart;range=+1.91;pitch=-0.76;fall=-3.66",
    gap: 0.35,
  },
  "confident-presenter-sarah": {
    targets: "confident-presenter",
    about: "af_sarah, whose endings fall by themselves, lowered and slowed slightly: a second timbre",
    voice: "timbre=af_sarah;pace=-0.74;pitch=-0.61;fall=-1.04",
    gap: 0.35,
  },
  "calm-narrator": {
    targets: "calm-narrator",
    about: "bm_george, an even British voice, slowed a step and a half with a narrower range and settled endings",
    voice: "timbre=bm_george;pace=-1.5;range=-1;pitch=-0.3;fall=-1.5",
    splitSentences: true,
    gap: 1.0,
  },
  "warm-storyteller": {
    targets: "warm-storyteller",
    about: "af_sarah slowed three steps with slightly wider intonation and long gaps between sentences",
    voice: "timbre=af_sarah;range=+0.77;pace=-2.99",
    splitSentences: true,
    gap: 0.85,
  },
  "warm-storyteller-kore": {
    targets: "warm-storyteller",
    about: "af_kore slowed, intonation untouched: a second timbre",
    voice: "timbre=af_kore;pace=-3.25",
    splitSentences: true,
    gap: 0.75,
  },
  "brisk-announcer": {
    targets: "brisk-announcer",
    about: "bm_fable, a British voice, with intonation narrowed and endings firmed",
    voice: "timbre=bm_fable;range=-1.3;fall=-1.07",
  },
};

/** '14 st or more', '190 to 225 wpm', '-2 st or less' */
export function describe(t: Target): string {
  if (t.lo !== null && t.hi !== null) return `${t.lo} to ${t.hi} ${t.unit}`;
  return t.lo !== null ? `${t.lo} ${t.unit} or more` : `${t.hi} ${t.unit} or less`;
}

/** The targets in the form parseTargets reads: "range>=14,pace=190..225,pitch=130..170,fall<=-2". */
export function targetSpec(set: TargetSet): string {
  const short = (key: Metric) => Object.keys(METRICS).find((name) => METRICS[name].key === key)!;
  return set.targets.map((t) => (t.lo !== null && t.hi !== null ? `${short(t.key)}=${t.lo}..${t.hi}` : t.lo !== null ? `${short(t.key)}>=${t.lo}` : `${short(t.key)}<=${t.hi}`)).join(",");
}

/**
 * Targets from a name in TARGETS or from a spec such as "pace=190..225,range>=14,pitch=130..170,fall<=-2"
 * (metrics: pitch in Hz, range in semitones, pace in words per minute, pauses in seconds, fall in semitones).
 */
export function parseTargets(spec: string): TargetSet {
  if (TARGETS[spec]) return TARGETS[spec];
  const targets = spec.split(",").map((part) => {
    const match = /^\s*([a-z]+)\s*(=|>=|<=)\s*(-?\d+(?:\.\d+)?)(?:\.\.(-?\d+(?:\.\d+)?))?\s*$/.exec(part);
    const metric = match && METRICS[match[1]];
    if (!match || !metric || (match[2] === "=") !== (match[4] !== undefined)) {
      throw new Error(`cannot read target "${part.trim()}": use a name (${Object.keys(TARGETS).join(", ")}) or parts like pace=190..225, range>=14, fall<=-2 with ${Object.keys(METRICS).join(", ")}`);
    }
    const [a, b] = [Number(match[3]), Number(match[4])];
    return { ...metric, lo: match[2] === "<=" ? null : a, hi: match[2] === "=" ? b : match[2] === "<=" ? a : null, why: "" };
  });
  return { label: spec, who: "", targets };
}

export interface Score {
  label: string;
  met: number;
  of: number;
  rows: (Target & { value: number | null; met: boolean })[];
}

/** Compare measured delivery with a set of targets. A missing measurement counts as not met. */
export function score(measured: Partial<Record<Metric, number>>, set: TargetSet): Score {
  const rows = set.targets.map((t) => {
    const value = measured[t.key] ?? null;
    return { ...t, value, met: value !== null && (t.lo === null || value >= t.lo) && (t.hi === null || value <= t.hi) };
  });
  return { label: set.label, met: rows.filter((r) => r.met).length, of: rows.length, rows };
}
