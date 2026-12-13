// Resolve a cast and pronunciation sheet before we spend time on synthesis.
// A line without a cast is always prose, including "Note: ..." and times like 12:30.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ASSETS } from "./paths.ts";
import { PERSONAS, type Pacing } from "./personas.ts";
import { type Segment, displayText, splitWords } from "./markup.ts";

export interface Speaker {
  persona?: string;
  voice?: string;
  speed?: number;
  gap?: number;
  pacing?: Pacing;
}
export type Cast = Record<string, string | Speaker>;
type ResolvedSpeaker = Speaker & { voice: string; splitSentences?: boolean };
export type Lexicon = Record<string, string>;
export interface Direction {
  cast?: Cast;
  lexicon?: Lexicon;
  pacing?: Pacing;
  splitSentences?: boolean;
}
export function pacing(value: string): Pacing {
  if (value === "teaching" || value === "conversational" || value === "steady") return value;
  throw new Error(`unknown pacing "${value}". Choose teaching, conversational or steady`);
}

export function castFrom(spec: string): Cast {
  if (spec.endsWith(".json")) {
    const file = JSON.parse(readFileSync(spec, "utf8"));
    return file?.cast && Array.isArray(file.segments) ? file.cast : file;
  }
  const cast: Cast = Object.create(null);
  for (const pair of spec.split(",")) {
    const [name, persona, extra] = pair.split("=").map((s) => s.trim());
    if (!name || !persona || extra !== undefined || name in cast) throw new Error('use --cast "Ada=patient-teacher,Sam=curious-host" or --cast FILE.json');
    cast[name] = persona;
  }
  return cast;
}

function object(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function resolveCast(cast: Cast): Map<string, ResolvedSpeaker> {
  const result = new Map<string, ResolvedSpeaker>();
  if (!object(cast) || !Object.keys(cast).length) throw new Error("the cast must map speaker names to personas");
  for (const [name, item] of Object.entries(cast)) {
    if (!/^[\p{L}\d][\p{L}\p{M}\d ._'’-]*$/u.test(name) || name.trim() !== name) throw new Error(`invalid speaker name "${name}"`);
    const s = typeof item === "string" ? { persona: item } : item;
    if (!object(s) || (!s.persona && !s.voice) || Object.keys(s).some((k) => !["persona", "voice", "speed", "gap", "pacing"].includes(k)))
      throw new Error(`${name} needs a persona or voice, with optional speed, gap and pacing`);
    if (s.persona !== undefined && (typeof s.persona !== "string" || !Object.hasOwn(PERSONAS, s.persona))) throw new Error(`unknown persona "${s.persona}" for ${name}`);
    if (s.voice !== undefined && (typeof s.voice !== "string" || !s.voice.trim())) throw new Error(`invalid voice for ${name}`);
    if (s.speed !== undefined && (!Number.isFinite(s.speed) || s.speed <= 0)) throw new Error(`invalid speed for ${name}`);
    if (s.gap !== undefined && (!Number.isFinite(s.gap) || s.gap < 0)) throw new Error(`invalid gap for ${name}`);
    if (s.pacing !== undefined) pacing(s.pacing);
    const preset = s.persona ? PERSONAS[s.persona] : undefined;
    result.set(name, { ...preset, ...s, voice: s.voice ?? preset!.voice });
  }
  return result;
}

/** A turn may wrap. Reject an unknown label instead of speaking it in the previous voice. */
export function dialogue(source: string, names: ReadonlyMap<string, unknown>): string {
  const lines: string[] = [];
  for (const [i, line] of source.split(/\r?\n/).entries()) {
    if (!line.trim()) {
      if (lines.length) lines.push("");
      continue;
    }
    const label = /^\s*([\p{L}\d][\p{L}\p{M}\d ._'’-]*):/u.exec(line);
    // Join wrapped prose before the heading and list heuristics see it. Keep paragraph breaks.
    if (lines.length && (!label || /^\s*(?:\d{1,2}:\d\d\b|https?:\/\/)/i.test(line))) {
      if (lines.at(-1)) lines[lines.length - 1] += " " + line.trim();
      else lines.push(line);
      continue;
    }
    if (!label || !names.has(label[1])) throw new Error(`line ${i + 1}: expected a speaker from the cast (${[...names.keys()].join(", ")}) followed by ": "`);
    lines.push(`{speaker:${label[1]}}${line.slice(label[0].length)}`);
  }
  return lines.join("\n");
}

/** One written word per entry. Leave punctuation and explicit links alone so caption/cue indices survive. */
export function pronunciations(sheet: Lexicon): (text: string) => string {
  if (!object(sheet)) throw new Error("the lexicon must map words to pronunciations");
  const vocab = JSON.parse(readFileSync(join(ASSETS, "vocab.json"), "utf8"));
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(sheet)) {
    if (!key || /[\s()[\]{}]/.test(key) || typeof value !== "string" || !/[\p{L}\p{N}]/u.test(value) || /[\r\n()[\]{}]/.test(value))
      throw new Error(`invalid lexicon entry "${key}". Use one written word and plain words or /phonemes/`);
    const say = value.trim();
    if (say.startsWith("/") && (!/^\/[^/]+\/$/.test(say) || !/\p{L}/u.test(say) || [...say.slice(1, -1)].some(c => !Object.hasOwn(vocab, c))))
      throw new Error(`invalid phonemes for "${key}". See references/phonemes.md or use plain words`);
    entries.set(key, say.startsWith("/") ? say : "=" + say);
  }
  return (text) => splitWords(text).map((word) => {
    if (word.includes("](")) return word;
    const [, left, key, right] = /^([("'“‘]*)(.*?)([.,;:!?)"'”’…]*)$/u.exec(word)!;
    let value = entries.get(key);
    // With a respelling, let the dictionary form the possessive ("Bloom's" vs "Rose's").
    // A phoneme entry needs its own possessive because the suffix depends on the final sound.
    if (!value && /['’]s$/i.test(key)) {
      const base = entries.get(key.slice(0, -2));
      if (base?.startsWith("=")) value = base + "'s";
    }
    return value ? `${left}[${key}](${value})${right}` : word;
  }).join(" ");
}

const question = (text: string) => /\?["'”’)\]]*$/.test(text);

/** Deliberate, repeatable changes at sentence boundaries. Never split a term or stretch a waveform. */
export function delivery(segment: Segment, mode: Pacing, speed: number, gap: number) {
  const text = displayText(segment.text);
  const words = text.split(/\s+/);
  const asks = question(text);
  const terms = words.filter((word) => /[A-Z]{2}|[a-z][A-Z]|\d|[+#]/.test(word)).length;
  const dense = terms >= 2 || words.length >= 20;
  const recap = /^(?:in short|remember|the key|in other words|notice|the point|here['’]s the catch)\b/i.test(text);
  const light = words.length <= 6 && !asks && !recap && !dense;
  const teaching = mode === "teaching";
  const rate = dense ? 0.955 : recap ? 0.965 : asks ? (teaching ? 0.98 : 1.025) : light ? 1.025 : 1;
  const beat = asks ? (teaching ? 1.65 : 1.2) : dense || recap ? 1.25 : light ? 0.8 : 1;
  // A directed speed is absolute until reset. Fixed pacing leaves the voice's natural inflection intact.
  segment.speed ??= mode === "steady" ? speed : Math.round(speed * rate * 1000) / 1000;
  segment.gapAfter = mode === "steady" ? gap : Math.round(gap * beat * 1000) / 1000;
}

/** Avoid a narrator's full paragraph pause at a change of speaker. */
export function handoff(previous: Segment): number {
  const gap = previous.gapAfter ?? 0.35;
  return Math.min(question(displayText(previous.text)) ? 0.52 : 0.4, gap);
}
