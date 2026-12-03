// Compares the skill's text-to-phoneme code (scripts/lib/g2p.ts) with misaki 0.9.4, the Python original it was
// ported from. The reference (fixtures/g2p_reference.json.gz) is misaki's output for every line of
// fixtures/g2p_corpus.txt in American and British English. Needs the models: node local-tts/scripts/setup.ts
//
//   node --test tests/g2p.test.ts                 summary
//   G2P_VERBOSE=1 node --test tests/g2p.test.ts   plus every difference, by category
//
// A "word" is the run of tokens up to one that carries whitespace (what word timings use).
// Differences are put in three groups:
//   heteronym  sentences from the corpus's "heteronyms" section (spaCy's tag choice decides them)
//   fallback   words either side sent to espeak-ng (native espeak in Python, WebAssembly here)
//   other      everything else; acceptance thresholds apply to this group

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { createG2P, type G2P } from "../local-tts/scripts/lib/g2p.ts";
import { MODELS } from "../local-tts/scripts/lib/paths.ts";

interface RefToken { text: string; phonemes: string | null; whitespace: string; rating: number | null }
interface RefSentence { text: string; british: boolean; category: string; tokens: RefToken[] }
interface Word { text: string; phonemes: string; fallback: boolean }

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = MODELS;
const verbose = !!process.env.G2P_VERBOSE;
const reference: RefSentence[] = JSON.parse(gunzipSync(readFileSync(join(here, "fixtures/g2p_reference.json.gz"))).toString("utf8"));

const PY_FALLBACK = 2; // misaki's EspeakFallback rating
const TS_FALLBACK = 1;

function words(tokens: RefToken[], fallbackRating: number): Word[] {
  const out: Word[] = [];
  let cur: Word = { text: "", phonemes: "", fallback: false };
  for (const t of tokens) {
    cur.text += t.text;
    cur.phonemes += t.phonemes ?? "";
    cur.fallback ||= t.rating === fallbackRating;
    if (t.whitespace) {
      out.push(cur);
      cur = { text: "", phonemes: "", fallback: false };
    }
  }
  if (cur.text) out.push(cur);
  return out;
}

const joined = (tokens: RefToken[]) => tokens.map((t) => (t.phonemes ?? "") + t.whitespace).join("").trim();

test("G2P matches misaki", async () => {
  const g2ps = new Map<boolean, G2P>();
  for (const british of [false, true]) {
    const t0 = performance.now();
    g2ps.set(british, await createG2P({ british, dataDir, faithful: true }));
    console.log(`load ${british ? "gb" : "us"}: ${(performance.now() - t0).toFixed(0)} ms`);
  }

  let sentences = 0, segmentationSame = 0;
  const stats = { other: { sent: 0, sentSame: 0, words: 0, wordsSame: 0 }, heteronym: { sent: 0, sentSame: 0, words: 0, wordsSame: 0 } };
  let fallbackWords = 0, fallbackDiffer = 0;
  const diffs: Record<string, string[]> = { segmentation: [], heteronym: [], fallback: [], other: [] };
  const byCategory = new Map<string, { sent: number; sentSame: number; words: number; wordsSame: number }>();
  let elapsed = 0;

  for (const ref of reference) {
    const t0 = performance.now();
    const ours = await g2ps.get(ref.british)!(ref.text);
    elapsed += performance.now() - t0;
    sentences++;
    const accent = ref.british ? "gb" : "us";
    const a = words(ref.tokens, PY_FALLBACK), b = words(ours, TS_FALLBACK);
    const sameSegmentation = a.length === b.length && a.every((w, i) => w.text === b[i].text);
    if (sameSegmentation) segmentationSame++;
    else diffs.segmentation.push(`[${accent}] ${ref.text}\n    py: ${a.map((w) => w.text).join(" | ")}\n    ts: ${b.map((w) => w.text).join(" | ")}`);

    const group = ref.category === "heteronyms" ? stats.heteronym : stats.other;
    if (!byCategory.has(ref.category)) byCategory.set(ref.category, { sent: 0, sentSame: 0, words: 0, wordsSame: 0 });
    const cat = byCategory.get(ref.category)!;
    let hasFallback = false, sentenceSame = sameSegmentation;
    for (let i = 0; i < a.length; i++) {
      const ws = sameSegmentation ? b[i] : undefined;
      if (a[i].fallback || ws?.fallback) {
        hasFallback = true;
        fallbackWords++;
        if (ws?.phonemes !== a[i].phonemes) {
          fallbackDiffer++;
          diffs.fallback.push(`[${accent}] ${a[i].text}: py ${a[i].phonemes}  ts ${ws?.phonemes ?? "(segmentation differs)"}`);
        }
        continue;
      }
      group.words++;
      cat.words++;
      if (ws?.phonemes === a[i].phonemes) {
        group.wordsSame++;
        cat.wordsSame++;
      }
      else {
        sentenceSame = false;
        const kind = group === stats.heteronym ? "heteronym" : "other";
        diffs[kind].push(`[${accent}] ${a[i].text}: py ${a[i].phonemes}  ts ${ws?.phonemes ?? "(segmentation differs)"}   <- ${ref.text}`);
      }
    }
    if (group === stats.heteronym || !hasFallback) {
      const same = sentenceSame && joined(ref.tokens) === joined(ours);
      group.sent++;
      cat.sent++;
      if (same) {
        group.sentSame++;
        cat.sentSame++;
      }
    }
  }

  const pct = (n: number, d: number) => `${((100 * n) / d).toFixed(2)}% (${n}/${d})`;
  console.log(`sentences: ${sentences} (${reference.filter((r) => !r.british).length} per accent), ${(elapsed / sentences).toFixed(2)} ms each`);
  console.log(`word segmentation identical: ${pct(segmentationSame, sentences)}`);
  console.log(`other sentences (no fallback word), exact phonemes: ${pct(stats.other.sentSame, stats.other.sent)}`);
  console.log(`other words, same phonemes: ${pct(stats.other.wordsSame, stats.other.words)}`);
  console.log(`heteronym sentences, exact phonemes: ${pct(stats.heteronym.sentSame, stats.heteronym.sent)}`);
  console.log(`heteronym-section words, same phonemes: ${pct(stats.heteronym.wordsSame, stats.heteronym.words)}`);
  console.log(`fallback words differing: ${fallbackDiffer} of ${fallbackWords}`);
  console.log("by corpus section (sentences without fallback words; words outside fallback):");
  for (const [name, c] of byCategory) console.log(`  ${name.padEnd(14)} sentences ${pct(c.sentSame, c.sent).padEnd(20)} words ${pct(c.wordsSame, c.words)}`);
  for (const [kind, list] of Object.entries(diffs)) {
    console.log(`${kind} differences: ${list.length}`);
    if (verbose) for (const d of list) console.log(`  ${d}`);
  }

  assert.ok(segmentationSame / sentences >= 0.995, "word segmentation below 99.5%");
  assert.ok(stats.other.wordsSame / stats.other.words >= 0.99, "word agreement below 99%");
  assert.ok(stats.other.sentSame / stats.other.sent >= 0.95, "sentence agreement below 95%");
});

test("smoke: Hello world", async () => {
  const g2p = await createG2P({ british: false, dataDir });
  const tokens = await g2p("Hello world, this is a test of the timing.");
  assert.equal(tokens.map((t) => t.phonemes + t.whitespace).join(""), "həlˈO wˈɜɹld, ðɪs ɪz ɐ tˈɛst ʌv ðə tˈImɪŋ.");
  assert.equal(tokens.map((t) => t.text + t.whitespace).join(""), "Hello world, this is a test of the timing.");
});
