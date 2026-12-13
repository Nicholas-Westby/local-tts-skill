// Collect risks over the whole script, then audition a bounded selection with the same
// phonemes, speakers, emphasis and rates. No timeline padding or full-length synthesis.
import type { G2PToken } from "./g2p.ts";
import { type Kokoro, joinReadings } from "./kokoro.ts";
import { EMPH, type Script, type Segment, displayText, splitWords } from "./markup.ts";

const PRIORITY = { guessed: 10, spelled: 8, name: 6, reading: 4, override: 3, term: 2 };
const SAMPLE_WORDS = 34, SAMPLE_SOUNDS = 240, SAMPLE_CLIPS = 3;
type Reason = keyof typeof PRIORITY;
export interface Finding {
  reason: Reason;
  text: string;
  phonemes: string;
  speaker?: string;
  context: string;
  reading?: string;
  alternative?: string;
  /** Zero-based word indices, including repeated uses of this reading. */
  words: number[];
  sample_word?: number;
  sample_source_word?: number;
}
interface Excerpt {
  segment: Segment;
  first: number;
  words: number;
  size: number;
  findings: Map<Finding, number>;
}

function reason(token: G2PToken, original: string): Reason | undefined {
  if (token.rating === null) return;
  if (token.rating === 1) return "guessed";
  if (token.spelled) return "spelled";
  if (token.rating === 2 && /^\p{Lu}/u.test(token.text)) return "name";
  if (token.chosen) return "reading";
  if (token.rating === 5 && original.includes("](")) return "override";
  if (token.as || /[a-z][A-Z]|[A-Z]{2}|[a-zA-Z]\d/.test(token.text)) return "term";
}

export function preflight(engine: Kokoro, script: Script) {
  const known = new Map<string, Finding>();
  const clips: Excerpt[] = [];
  let total = 0;
  const source = script.segments.flatMap((segment) => splitWords(segment.text));
  for (const segment of script.segments) {
    if (!segment.tokens) throw new Error("preflight needs a script prepared by readScript");
    const tokens = segment.tokens;
    const ends = engine.sentenceEnds(joinReadings([segment.text], [tokens]));
    if (!ends) throw new Error("the prepared reading no longer matches the script");
    const words = splitWords(segment.text);
    let start = 0, offset = 0, size = 0;
    let risks = new Map<Finding, number>();
    const close = (to: number, end: number) => {
      const cues = segment.cues.filter(([name, i]) => name === EMPH && i >= start && i < to)
        .map(([name, i]): [string, number] => [name, i - start]);
      const part: Segment = {
        text: words.slice(start, to).join(" "), voice: segment.voice, speed: segment.speed,
        tokens: tokens.slice(offset, end), speaker: segment.speaker, cues, pauseBefore: 0, ends: "line",
        gapAfter: Math.min(0.8, segment.gapAfter ?? 0.42),
      };
      if (size > 0) clips.push({ segment: part, first: total + start, words: to - start, size, findings: risks });
      start = to;
      offset = end;
      size = 0;
      risks = new Map();
    };
    let from = 0, index = 0;
    for (let k = 0; k < tokens.length; k++) {
      if (!tokens[k].whitespace && k < tokens.length - 1) continue;
      const unit = tokens.slice(from, k + 1);
      const cost = unit.reduce((n, t) => n + t.phonemes.length, 1);
      if (index > start && (index - start >= 16 || size + cost > 125)) close(index, from);
      for (const token of unit) {
        const kind = reason(token, words[index]);
        if (!kind) continue;
        const key = [kind, token.text.toLowerCase(), token.phonemes, segment.speaker, segment.voice].join("\n");
        let finding = known.get(key);
        if (!finding) {
          const choice = token.chosen;
          finding = {
            reason: kind, text: token.text, phonemes: token.phonemes, speaker: segment.speaker,
            context: displayText(source.slice(Math.max(0, total + index - 4), total + index + 5).join(" ")),
            reading: choice?.is ?? token.as,
            alternative: choice ? `${choice.otherIs}: [${token.text}](/${choice.other}/)` : undefined,
            words: [],
          };
          known.set(key, finding);
        }
        if (finding.words.at(-1) !== total + index) finding.words.push(total + index);
        if (!risks.has(finding)) risks.set(finding, index - start);
      }
      size += cost;
      if (ends.has(index)) close(index + 1, k + 1);
      from = k + 1;
      index++;
    }
    if (start < words.length) close(words.length, tokens.length);
    total += words.length;
  }

  // Greedy coverage, preferring new readings and new voices. A single ordinary line is enough
  // for a clean script. Bound sounds as well as words (a single version number can be long).
  const selected: Excerpt[] = [];
  const heard = new Set<Finding>(), voices = new Set<string>();
  let room = SAMPLE_WORDS, sounds = SAMPLE_SOUNDS;
  for (let turn = 0; turn < SAMPLE_CLIPS; turn++) {
    let best: Excerpt | undefined;
    let top = 0;
    for (const clip of clips) {
      if (clip.words > room || clip.size > sounds || selected.includes(clip)) continue;
      let score = voices.has(clip.segment.voice!) ? 0 : 6;
      for (const finding of clip.findings.keys()) if (!heard.has(finding)) score += PRIORITY[finding.reason];
      // When two excerpts cover the same risks, prefer enough speech to judge the voice.
      if (score > top || (score === top && best && Math.abs(clip.words - 9) < Math.abs(best.words - 9))) [best, top] = [clip, score];
    }
    if (!best) break;
    selected.push(best);
    voices.add(best.segment.voice!);
    for (const f of best.findings.keys()) heard.add(f);
    room -= best.words;
    sounds -= best.size;
  }
  let count = 0;
  const ranges = selected.sort((a, b) => a.first - b.first).map((clip) => {
    for (const [finding, i] of clip.findings) {
      finding.sample_word ??= count + i;
      finding.sample_source_word ??= clip.first + i;
    }
    count += clip.words;
    return { first_word: clip.first, n_words: clip.words };
  });
  const findings = [...known.values()].sort((a, b) => PRIORITY[b.reason] - PRIORITY[a.reason]);
  const sample: Script = { segments: selected.map((c) => c.segment), pauseAfter: 0, endCues: [] };
  return { sample, report: { total_words: total, sample_words: count, ranges, findings } };
}

export function describePreflight(report: ReturnType<typeof preflight>["report"], times?: { s: number }[]): string[] {
  const risks = report.findings.filter((f) => f.reason !== "term" && f.reason !== "override");
  const lines = [`Preflight: ${report.total_words} words, ${risks.length} readings to review, ${report.sample_words} words selected.${times ? "" : " Add --out sample.wav to hear and check the selection."}`];
  for (const f of risks) {
    const at = f.sample_word === undefined ? undefined : times?.[f.sample_word]?.s;
    const where = `word ${f.words[0] + 1}${f.words.length > 1 ? ` (${f.words.length} uses)` : ""}${at !== undefined ? `, sample ${at.toFixed(2)}s from word ${f.sample_source_word! + 1}` : ""}`;
    lines.push(`  ${f.reason} ${f.text} /${f.phonemes}/${f.reading ? ` (${f.reading})` : ""} — ${f.speaker ? f.speaker + ", " : ""}${where} in "${f.context}"${f.alternative ? `. Alternative ${f.alternative}` : ""}`);
  }
  const terms = report.findings.filter((f) => f.reason === "term" || f.reason === "override");
  if (terms.length) {
    const list = terms.slice(0, 12).map((f) => `${f.text} → ${f.reading ?? `/${f.phonemes}/`}`);
    if (terms.length > list.length) list.push(`and ${terms.length - list.length} more (see --phonemes)`);
    lines.push(`  Terms and overrides: ${list.join(", ")}`);
  }
  if (risks.length) lines.push("  Check the sense in context. For a name use [Name](=spoken words) or --lexicon FILE.json. Recognition alone cannot distinguish identical spellings.");
  return lines;
}
