// SPDX-License-Identifier: Apache-2.0
//
// English grapheme-to-phoneme conversion for Kokoro-82M.
//
// A port of misaki's English G2P (misaki/en.py and the EspeakFallback in misaki/espeak.py,
// misaki 0.9.4, Apache-2.0, by hexgrad: https://github.com/hexgrad/misaki), which produced the
// phonemes Kokoro was trained on. Lexicon lookups, special cases, -s/-ed/-ing stemming, numbers,
// currency, stress rules and token merging follow en.py line by line.
//
// As a derivative of misaki, this file stays under the Apache License 2.0 (licenses/Apache-2.0.txt
// in the skill folder); the rest of the skill is MIT. THIRD_PARTY_NOTICES.md has the full list.
//
// What differs from the original:
// - No spaCy. `tokenize` reproduces spaCy's English tokenizer rules (spaCy is MIT, by Explosion:
//   licenses/spaCy-MIT.txt) for ordinary Latin-script text (prefixes, suffixes, infixes,
//   abbreviations, URLs), and `tagWords` guesses the few part-of-speech tags en.py looks at (see
//   the table above `tagWords`).
// - A word with two readings ("lives", "record", "read") is decided by heteronyms.ts from the
//   words around it, where misaki goes by spaCy's tag.
// - Text that is not read as written (12:05, 5 km, Lt. Col., pages 3-7) gets its words from
//   spoken.ts.
// - A word the two dictionaries lack, such as a name, is looked up in CMUdict (cmudict.ts) before
//   espeak-ng is asked to guess; assets/names.json corrects names, and a few other words ("nobody"),
//   that the dictionaries get wrong.
// - An ordinary word in capitals is read as the word ("FREE SHIPPING", "It WORKS!"), not spelled.
// - Acronyms and technical terms that are said as words (JSON, README, nginx) are read from
//   assets/terms.json. A word in capitals that no dictionary has is spelled only if it is short or
//   cannot be said as written (XHTML); a longer one that can is guessed (NOVALUME): `Lexicon.guessed`.
// - A compound with an acronym that is said as letters is said as its parts, each a word of its own
//   ("CI-green" as "CI green", "AI-powered", "API_KEY"), where misaki runs the parts into one word
//   and takes the stress off the lighter ones: `wordsApart`.
// - A full stop after a single capital ends the sentence where a sentence plainly begins after
//   it ("plan B. Then..."), and an emoji is not read out.
// - Numbers are spelled by `cardinal`/`ordinal`/`year`/`floatWords`, written here to give the
//   words num2words gives for English (exact for integers below 2^53).
// - The espeak-ng fallback is espeak-ng compiled to WebAssembly (npm `phonemizer`), which has
//   no tie option; the tie marks misaki's mapping relies on are restored by `restoreTies`.
// - Ratings: 5 inline override, 4 gold lexicon, special case or chosen reading, 3 silver lexicon
//   or derived, 2 CMUdict, 1 espeak fallback (misaki reports 2), null for punctuation.
// - The gold/silver dictionaries are read from `dataDir` (not bundled); their case variants
//   (misaki's grow_dictionary) are resolved lazily on lookup.

import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Names, toBritish } from "./cmudict.ts";
import { type Choice, Chooser } from "./heteronyms.ts";
import { ASSETS, dep } from "./paths.ts";
import { OPENERS, readings } from "./spoken.ts";

export interface G2PToken {
  text: string;
  phonemes: string;
  whitespace: string;
  rating: number | null;
  /** The words this token was read as, where it is not read as written: "twelve oh five" for 12:05. */
  as?: string;
  /** For a word with two readings ("lives", "record"): what the chosen one is, and the one that was not chosen. */
  chosen?: { is: string; other: string; otherIs: string };
  /** A word in capitals that no dictionary has, spelled letter by letter although it may not be said that way. */
  spelled?: true;
}
export interface G2P { (text: string): Promise<G2PToken[]>; british: boolean }

type Entry = string | Record<string, string | null>;
type Dict = Record<string, Entry>;
type Result = [string | null, number | null];

interface MToken {
  text: string;
  tag: string;
  whitespace: string;
  phonemes: string | null;
  isHead: boolean;
  alias: string | null;
  stress: number | null;
  currency: string | null;
  numFlags: string;
  prespace: boolean;
  rating: number | null;
  /** The words given for this token by a [text](=words) link or by spoken.ts. */
  as: string | null;
  /** The reading chosen for a word that has two (heteronyms.ts). */
  reading: Choice | null;
  /** In a token merged from several ("last-minute"): the readings chosen for its parts, in order. */
  parts: [string, Choice][];
}

interface Context { futureVowel: boolean | null; futureTo: boolean }

function mtoken(text: string, tag: string, whitespace: string, from?: Partial<MToken>): MToken {
  return {
    text, tag, whitespace, phonemes: null, isHead: true, alias: null, stress: null, currency: null,
    numFlags: "", prespace: false, rating: null, as: null, reading: null, parts: [], ...from,
  };
}

// ----------------------------------------------------------------------------- constants

const PUNCTS = new Set(';:,.!?—…"“”');
const NON_QUOTE_PUNCTS = new Set(';:,.!?—…');
const SUBTOKEN_JUNKS = new Set("',-._‘’/");
const PUNCT_TAGS = new Set([".", ",", "-LRB-", "-RRB-", "``", '""', "''", ":", "$", "#", "NFP"]);
const PUNCT_TAG_PHONEMES = new Map([["-LRB-", "("], ["-RRB-", ")"], ["``", "“"], ['""', "”"], ["''", "”"]]);
const CONSONANTS = new Set("bdfhjklmnpstvwzðŋɡɹɾʃʒʤʧθ");
const US_TAUS = new Set("AIOWYiuæɑəɛɪɹʊʌ");
const CURRENCIES = new Map([["$", ["dollar", "cent"]], ["£", ["pound", "pence"]], ["€", ["euro", "cent"]]]);
const ORDINALS = new Set(["st", "nd", "rd", "th"]);
const ADD_SYMBOLS = new Map([[".", "dot"], ["/", "slash"]]);
const SYMBOLS = new Map([["%", "percent"], ["&", "and"], ["+", "plus"], ["@", "at"]]);
const PRIMARY = "ˈ";
const SECONDARY = "ˌ";
const VOWELS = new Set("AIOQWYaiuæɑɒɔəɛɜɪʊʌᵻ");
const DIPHTHONGS = new Set("AIOQWYʤʧ");
const LINK = /\[([^\]]+)\]\(([^)]*)\)/g;
const SUBTOKEN = /^['‘’]+|\p{Lu}(?=\p{Lu}\p{Ll})|(?:^-)?(?:\d?[,.]?\d)+|[-_]+|['‘’]{2,}|\p{L}*?(?:['‘’]\p{L})*?\p{Ll}(?=\p{Lu})|\p{L}+(?:['‘’]\p{L})*|[^-_\p{L}'‘’\d]|['‘’]+$/gu;

// Python str predicates used by en.py.
const isAlpha = (s: string) => /^\p{L}+$/u.test(s);
const isDigit = (s: string) => /^[0-9]+$/.test(s);
const isLower = (s: string) => s === s.toLowerCase();
const isUpper = (s: string) => s === s.toUpperCase();
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const lexiconOrds = (s: string) => /^[-'A-Za-z]*$/.test(s);
const stressWeight = (ps: string | null) => (ps ? [...ps].reduce((n, c) => n + (DIPHTHONGS.has(c) ? 2 : 1), 0) : 0);

function applyStress(ps: string | null, stress: number | null): string | null {
  if (ps === null || stress === null) return ps;
  const hasAny = ps.includes(PRIMARY) || ps.includes(SECONDARY);
  const hasVowel = [...ps].some((c) => VOWELS.has(c));
  const restress = (s: string) => {
    // Move each stress mark to just before the next vowel.
    const chars = [...s];
    const keyed = chars.map((c, i): [number, string] => {
      if (c !== PRIMARY && c !== SECONDARY) return [i, c];
      const j = chars.findIndex((v, k) => k >= i && VOWELS.has(v));
      return [j - 0.5, c];
    });
    keyed.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    return keyed.map(([, c]) => c).join("");
  };
  if (stress < -1) return ps.replaceAll(PRIMARY, "").replaceAll(SECONDARY, "");
  if (stress === -1 || ((stress === 0 || stress === -0.5) && ps.includes(PRIMARY))) {
    return ps.replaceAll(SECONDARY, "").replaceAll(PRIMARY, SECONDARY);
  }
  if ((stress === 0 || stress === 0.5 || stress === 1) && !hasAny) return hasVowel ? restress(SECONDARY + ps) : ps;
  if (stress >= 1 && !ps.includes(PRIMARY) && ps.includes(SECONDARY)) return ps.replaceAll(SECONDARY, PRIMARY);
  if (stress > 1 && !hasAny) return hasVowel ? restress(PRIMARY + ps) : ps;
  return ps;
}

// ----------------------------------------------------------------------------- numbers (num2words, English)

const SMALL = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "  twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES = ["", "thousand", "million", "billion", "trillion", "quadrillion"];
const ORDINAL_WORDS = new Map(Object.entries({
  one: "first", two: "second", three: "third", four: "fourth", five: "fifth", six: "sixth",
  seven: "seventh", eight: "eighth", nine: "ninth", ten: "tenth", eleven: "eleventh", twelve: "twelfth",
}));

function below1000(n: number): string {
  const hundreds = Math.floor(n / 100), rest = n % 100;
  const restText = rest < 20 ? SMALL[rest] : TENS[Math.floor(rest / 10)] + (rest % 10 ? "-" + SMALL[rest % 10] : "");
  if (!hundreds) return restText;
  return SMALL[hundreds] + " hundred" + (rest ? " and " + restText : "");
}

function cardinal(n: number): string {
  if (n < 0) return "minus " + cardinal(-n);
  if (n < 1000) return below1000(n);
  const groups: number[] = [];
  for (let m = n; m > 0; m = Math.floor(m / 1000)) groups.push(m % 1000);
  const parts: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    if (!groups[i]) continue;
    const text = below1000(groups[i]) + (SCALES[i] ? " " + SCALES[i] : "");
    if (i === 0 && groups[0] < 100 && parts.length) parts.push("and " + text);
    else parts.push(text);
  }
  return parts.join(", ").replace(", and ", " and ");
}

function ordinal(n: number): string {
  const words = cardinal(n).split(" ");
  const last = words[words.length - 1].split("-");
  const w = last[last.length - 1];
  last[last.length - 1] = ORDINAL_WORDS.get(w) ?? (w.endsWith("y") ? w.slice(0, -1) + "ie" : w) + "th";
  words[words.length - 1] = last.join("-");
  return words.join(" ");
}

function year(n: number): string {
  const high = Math.floor(n / 100), low = n % 100;
  if (high === 0 || (high % 10 === 0 && low < 10) || high >= 100) return cardinal(n);
  return cardinal(high) + " " + (low === 0 ? "hundred" : low < 10 ? "oh-" + cardinal(low) : cardinal(low));
}

function floatWords(s: string): string {
  const value = Number(s);
  if (Number.isInteger(value)) return cardinal(value);
  const [pre, post = ""] = String(value).split(".");
  return [cardinal(Number(pre)), "point", ...[...post].map((d) => cardinal(Number(d)))].join(" ");
}

// ----------------------------------------------------------------------------- lexicon

// The consonants of a pronunciation with one mark per run of vowels: enough to tell "Los" from "lows".
const skeleton = (ps: string) => ps.replaceAll("ʔn", "tᵊn").replace(/[ˈˌː]/g, "").replace(/[AIOWYQaiuæɑɒəɛɪʊʌɔɜᵊᵻ]+/g, "V").replaceAll("ɾ", "t");

// The plural of "house" is said with a z, in compounds too ("houses", "greenhouses"), and "mouths" with the th of
// "this", as nouns and as verbs. The dictionaries give the nouns the voiceless sound.
const voiced = (word: string, ps: string) => (/houses$/i.test(word) ? ps.replace(/Ws(?=[ᵻɪə]z$)/, "Wz") : /^mouths$/i.test(word) ? ps.replace(/θs$/, "ðz") : ps);

class Lexicon {
  british: boolean;
  golds: Dict;
  silvers: Dict;
  names: Names | null;
  fixes = new Map<string, string>();
  phrases = new Map<string, string[]>();
  /** The letter groups that the dictionary's words begin with, end with and have in the middle (see `sayable`). */
  shapes: Record<"start" | "middle" | "end" | "vowels", Set<string>> | null = null;

  constructor(british: boolean, golds: Dict, silvers: Dict, names: Names | null) {
    this.british = british;
    this.golds = golds;
    this.silvers = silvers;
    this.names = names;
    if (!names) return;
    for (const dict of [golds, silvers]) {
      for (const word of Object.keys(dict)) {
        if (!/(?:houses|^mouths)$/i.test(word)) continue;
        const entry = dict[word];
        dict[word] = typeof entry === "string" ? voiced(word, entry) : Object.fromEntries(Object.entries(entry).map(([key, ps]) => [key, ps && voiced(word, ps)]));
      }
    }
    // assets/names.json: names the dictionaries get wrong, corrected by hand
    const table: { us: Record<string, string>; gb: Record<string, string>; phrases: Record<string, string> } = JSON.parse(readFileSync(join(ASSETS, "names.json"), "utf8"));
    const local = (ps: string, word: string) => (british ? toBritish(ps, word) : ps);
    for (const [word, ps] of Object.entries(table.us)) this.fixes.set(word, local(ps, word));
    for (const [phrase, ps] of Object.entries(table.phrases)) {
      const words = phrase.split(" ");
      this.phrases.set(phrase, ps.split(" ").map((p, i) => local(p, words[i])));
    }
    // British voices: a word of their own, or a phrase of their own ("Pall Mall")
    if (british) for (const [key, ps] of Object.entries(table.gb)) key.includes(" ") ? this.phrases.set(key, ps.split(" ")) : this.fixes.set(key, ps);
    // assets/terms.json: acronyms and technical terms that are said as words, or that the dictionaries get wrong
    const terms: { us: Record<string, string>; gb: Record<string, string> } = JSON.parse(readFileSync(join(ASSETS, "terms.json"), "utf8"));
    for (const [word, ps] of Object.entries(terms.us)) this.fixes.set(word, local(ps, word));
    if (british) for (const [word, ps] of Object.entries(terms.gb)) this.fixes.set(word, ps);
  }

  /** The hand-corrected pronunciation of a name or term, if it has one. A key with a capital letter matches that spelling only. */
  fixed(word: string): string | null {
    return this.fixes.get(word) ?? this.fixes.get(word.toLowerCase()) ?? null;
  }

  /**
   * Can a word be said as written? "NOVALUME" and "CONCACAF" can, "XHTML" and "RDBMS" cannot. The test is
   * the shape of English words: the letters before the first vowel, after the last one and between two
   * vowels have to be groups that words of the dictionary have in those places (between vowels, also an
   * ending followed by a beginning). A "y" counts as a vowel unless a vowel follows it.
   */
  sayable(word: string): boolean {
    const runs = (w: string) => w.replace(/y(?=[aeiou])/g, "Y").match(/[aeiouy]+|[^aeiouy]+/g) ?? [];
    const vowel = (run: string) => /^[aeiouy]/.test(run);
    if (!this.shapes) {
      const count = { start: new Map<string, number>(), middle: new Map<string, number>(), end: new Map<string, number>(), vowels: new Map<string, number>() };
      for (const key of Object.keys(this.golds)) {
        if (!/^[a-z]{3,}$/.test(key)) continue;
        const rs = runs(key);
        if (!rs.some(vowel)) continue;
        rs.forEach((run, i) => {
          const where = vowel(run) ? count.vowels : i === 0 ? count.start : i === rs.length - 1 ? count.end : count.middle;
          where.set(run, (where.get(run) ?? 0) + 1);
        });
      }
      // a group that fewer than five words have is an oddity ("tsk", "pfft"), not a shape of the language
      const usual = (m: Map<string, number>) => new Set([...m].filter(([, n]) => n >= 5).map(([run]) => run));
      this.shapes = { start: usual(count.start), middle: usual(count.middle), end: usual(count.end), vowels: usual(count.vowels) };
    }
    const { start, middle, end, vowels } = this.shapes;
    const rs = runs(word.toLowerCase());
    return /^[a-z]+$/i.test(word) && rs.some(vowel) && rs.every((run, i) => {
      if (vowel(run)) return vowels.has(run);
      if (i === 0) return start.has(run);
      if (i === rs.length - 1) return end.has(run);
      return middle.has(run) || [...run].some((_, k) => (k === 0 || end.has(run.slice(0, k))) && start.has(run.slice(k)));
    });
  }

  /** A word in capitals that no dictionary, table or rule of word forms knows: letters ("XHTML") unless it is long and can be said. */
  stranger(word: string): boolean {
    const wl = word.toLowerCase();
    return !!this.names && word.length > 1 && /^[A-Z]+$/.test(word) && this.fixed(word) === null && this.gold(word) === undefined &&
      !this.plain(wl) && this.names.find(wl).length === 0;
  }

  /**
   * Is this word in capitals said as written, as a guess, where misaki spells every such word? Yes with five
   * letters or more that can be said: "NOVALUME", "CONCACAF". In 512,000 words of text that was right for 42
   * of 45 words. With four letters it is closer (27 words such as "FISA" to 16 letters such as "UCLA"), and a
   * well-known one said as a word is the worse mistake, so those stay letters and are marked (`doubtful`).
   */
  guessed(word: string): boolean {
    // "US" and three letters is an agency: USPTO, USAAF
    return word.length > 4 && !/^US[A-Z]{3}$/.test(word) && this.stranger(word) && this.sayable(word);
  }

  /**
   * Spelled letter by letter, and possibly wrongly: a word in capitals that no dictionary has, with five
   * letters or more ("XHTML" is letters, "NTLDR" is not) or with four that can be said ("FISA", "UCLA").
   */
  doubtful(word: string): boolean {
    return word.length > 3 && this.stranger(word) && (word.length > 4 || this.sayable(word));
  }

  // misaki's grow_dictionary, resolved on lookup: "Word" finds "word" and "word" finds "Word".
  static find(d: Dict, k: string): Entry | undefined {
    if (Object.hasOwn(d, k)) return d[k];
    if (k.length < 2) return undefined;
    const lower = k.toLowerCase();
    if (k !== lower && k === capitalize(k) && Object.hasOwn(d, lower)) return d[lower];
    if (k === lower && capitalize(k) !== k && Object.hasOwn(d, capitalize(k))) return d[capitalize(k)];
    return undefined;
  }

  gold(k: string) { return Lexicon.find(this.golds, k); }
  silver(k: string) { return Lexicon.find(this.silvers, k); }

  getNNP(word: string): Result {
    const ps = [...word].filter((c) => isAlpha(c)).map((c) => this.gold(c.toUpperCase()));
    if (ps.some((p) => typeof p !== "string")) return [null, null];
    const s = applyStress(ps.join(""), 0)!;
    const i = s.lastIndexOf(SECONDARY);
    return [i < 0 ? s : s.slice(0, i) + PRIMARY + s.slice(i + 1), 3];
  }

  /**
   * Is the word, said as `ps`, said by the names of its letters, or does it end in capitals that are? "CI",
   * "API", "PhD", "GPUs" and "macOS" are; "NASA" and "JSON" are said as words, and the dictionary's "o-o" is
   * a sound, not letters.
   */
  lettered(word: string, ps: string | null): boolean {
    const plural = /\p{Lu}s$/u.test(word);
    const letters = [...(plural ? word.slice(0, -1) : word)].filter(isAlpha);
    const capitals = /\p{Lu}*$/u.exec(letters.join(""))![0];
    const spelled = capitals.length > 1 ? [...capitals] : /[-_]/.test(word) ? [] : letters;
    const names = spelled.map((c) => this.gold(c.toUpperCase()));
    if (!ps || names.length < 2 || names.some((n) => typeof n !== "string")) return false;
    const bare = (sounds: string) => sounds.replaceAll(PRIMARY, "").replaceAll(SECONDARY, "");
    const said = bare(plural ? this.s(names.join(""))! : names.join(""));
    return capitals.length > 1 ? bare(ps).endsWith(said) : bare(ps) === said;
  }

  getSpecialCase(word: string, tag: string, stress: number | null, ctx: Context): Result {
    if (tag === "ADD" && ADD_SYMBOLS.has(word)) return this.lookup(ADD_SYMBOLS.get(word)!, null, -0.5, ctx);
    if (SYMBOLS.has(word)) return this.lookup(SYMBOLS.get(word)!, null, null, ctx);
    const parts = word.split(".");
    if (word.replace(/^\.+|\.+$/g, "").includes(".") && isAlpha(word.replaceAll(".", "")) &&
        Math.max(...parts.map((p) => p.length)) < 3) return this.getNNP(word);
    if (word === "a" || word === "A") return [tag === "DT" ? "ɐ" : "ˈA", 4];
    if (word === "am" || word === "Am" || word === "AM") {
      if (tag.startsWith("NN")) return this.getNNP(word);
      if (ctx.futureVowel === null || word !== "am" || (stress && stress > 0)) return [this.gold("am") as string, 4];
      return ["ɐm", 4];
    }
    if (word === "an" || word === "An" || word === "AN") {
      if (word === "AN" && tag.startsWith("NN")) return this.getNNP(word);
      return ["ɐn", 4];
    }
    if (word === "I" && tag === "PRP") return [SECONDARY + "I", 4];
    if ((word === "by" || word === "By" || word === "BY") && parentTag(tag) === "ADV") return ["bˈI", 4];
    if (word === "to" || word === "To" || (word === "TO" && (tag === "TO" || tag === "IN"))) {
      return [ctx.futureVowel === null ? this.gold("to") as string : ctx.futureVowel ? "tʊ" : "tə", 4];
    }
    if (word === "in" || word === "In" || (word === "IN" && tag !== "NNP")) {
      return [(ctx.futureVowel === null || tag !== "IN" ? PRIMARY : "") + "ɪn", 4];
    }
    if (word === "the" || word === "The" || (word === "THE" && tag === "DT")) return [ctx.futureVowel === true ? "ði" : "ðə", 4];
    if (tag === "IN" && /^vs\.?$/i.test(word)) return this.lookup("versus", null, null, ctx);
    if (word === "used" || word === "Used" || word === "USED") {
      const used = this.gold("used") as Record<string, string>;
      return [(tag === "VBD" || tag === "JJ") && ctx.futureTo ? used.VBD : used.DEFAULT, 4];
    }
    return [null, null];
  }

  isKnown(word: string): boolean {
    if (this.gold(word) !== undefined || SYMBOLS.has(word) || this.silver(word) !== undefined || this.fixed(word) !== null) return true;
    if (!isAlpha(word) || !lexiconOrds(word)) return false;
    if (word.length === 1) return true;
    if (word === word.toUpperCase() && this.gold(word.toLowerCase()) !== undefined) return true;
    return isUpper(word.slice(1)) && !this.guessed(word);
  }

  lookup(word: string, tag: string | null, stress: number | null, ctx: Context | null): Result {
    const fix = this.fixed(word);
    if (fix !== null) return [applyStress(fix, stress), 4];
    let isNNP = false;
    if (isUpper(word) && this.gold(word) === undefined) {
      word = word.toLowerCase();
      isNNP = tag === "NNP";
    }
    let entry: Entry | null | undefined = this.gold(word), rating = 4;
    if (entry === undefined && !isNNP) [entry, rating] = [this.silver(word), 3];
    let ps: string | null = null;
    if (typeof entry === "string") ps = entry;
    else if (entry) {
      let key = tag;
      if (ctx && ctx.futureVowel === null && Object.hasOwn(entry, "None")) key = "None";
      else if (key === null || !Object.hasOwn(entry, key)) key = parentTag(key);
      ps = key !== null && Object.hasOwn(entry, key) ? entry[key] : entry.DEFAULT;
    }
    if (ps === null || (isNNP && !ps.includes(PRIMARY))) {
      const nnp = this.getNNP(word);
      if (nnp[0] !== null) return nnp;
    }
    return [applyStress(ps, stress), rating];
  }

  s(stem: string | null): string | null {
    if (!stem) return null;
    const last = stem[stem.length - 1];
    if ("ptkfθ".includes(last)) return stem + "s";
    if ("szʃʒʧʤ".includes(last)) return stem + (this.british ? "ɪ" : "ᵻ") + "z";
    return stem + "z";
  }

  stemS(word: string, tag: string | null, stress: number | null, ctx: Context | null): Result {
    if (word.length < 3 || !word.endsWith("s")) return [null, null];
    let stem: string;
    if (!word.endsWith("ss") && this.isKnown(word.slice(0, -1))) stem = word.slice(0, -1);
    else if ((word.endsWith("'s") || (word.length > 4 && word.endsWith("es") && !word.endsWith("ies"))) &&
             this.isKnown(word.slice(0, -2))) stem = word.slice(0, -2);
    else if (word.length > 4 && word.endsWith("ies") && this.isKnown(word.slice(0, -3) + "y")) stem = word.slice(0, -3) + "y";
    else return [null, null];
    const [ps, rating] = this.lookup(stem, tag, stress, ctx);
    return [this.s(ps), rating];
  }

  ed(stem: string | null): string | null {
    if (!stem) return null;
    const last = stem[stem.length - 1];
    if ("pkfθʃsʧ".includes(last)) return stem + "t";
    if (last === "d") return stem + (this.british ? "ɪ" : "ᵻ") + "d";
    if (last !== "t") return stem + "d";
    if (this.british || stem.length < 2) return stem + "ɪd";
    if (US_TAUS.has(stem[stem.length - 2])) return stem.slice(0, -1) + "ɾᵻd";
    return stem + "ᵻd";
  }

  stemEd(word: string, tag: string | null, stress: number | null, ctx: Context | null): Result {
    if (word.length < 4 || !word.endsWith("d")) return [null, null];
    let stem: string;
    if (!word.endsWith("dd") && this.isKnown(word.slice(0, -1))) stem = word.slice(0, -1);
    else if (word.length > 4 && word.endsWith("ed") && !word.endsWith("eed") && this.isKnown(word.slice(0, -2))) stem = word.slice(0, -2);
    else return [null, null];
    const [ps, rating] = this.lookup(stem, tag, stress, ctx);
    return [this.ed(ps), rating];
  }

  ing(stem: string | null): string | null {
    if (!stem) return null;
    const last = stem[stem.length - 1];
    if (this.british) {
      if (last === "ə" || last === "ː") return null;
    } else if (stem.length > 1 && last === "t" && US_TAUS.has(stem[stem.length - 2])) {
      return stem.slice(0, -1) + "ɾɪŋ";
    }
    return stem + "ɪŋ";
  }

  stemIng(word: string, tag: string | null, stress: number | null, ctx: Context | null): Result {
    if (word.length < 5 || !word.endsWith("ing")) return [null, null];
    let stem: string;
    if (word.length > 5 && this.isKnown(word.slice(0, -3))) stem = word.slice(0, -3);
    else if (this.isKnown(word.slice(0, -3) + "e")) stem = word.slice(0, -3) + "e";
    else if (word.length > 5 && /([bcdgklmnprstvxz])\1ing$|cking$/.test(word) && this.isKnown(word.slice(0, -4))) stem = word.slice(0, -4);
    else return [null, null];
    const [ps, rating] = this.lookup(stem, tag, stress, ctx);
    return [this.ing(ps), rating];
  }

  getWord(word: string, tag: string, stress: number | null, ctx: Context): Result {
    const special = this.getSpecialCase(word, tag, stress, ctx);
    if (special[0] !== null) return special;
    const fix = this.fixed(word);
    if (fix !== null) return [applyStress(fix, stress), 4];
    const written = word;
    const wl = word.toLowerCase();
    if (word.length > 1 && isAlpha(word.replaceAll("'", "")) && word !== wl && (tag !== "NNP" || word.length > 7) &&
        this.gold(word) === undefined && this.silver(word) === undefined &&
        (word === word.toUpperCase() || isLower(word.slice(1))) &&
        (this.gold(wl) !== undefined || this.silver(wl) !== undefined ||
         [this.stemS, this.stemEd, this.stemIng].some((fn) => fn.call(this, wl, tag, stress, ctx)[0]))) {
      word = wl;
    }
    if (word.length > 3 && word === word.toUpperCase() && this.gold(word) === undefined && this.gold(wl) === undefined && this.silver(wl) === undefined) {
      const name = this.names?.find(wl)[0]; // IKEA, ASUS: a name in capitals that only CMUdict knows is said, not spelled ("HTTPS" is not "http" + s)
      if (name !== undefined) return [applyStress(name, stress), 2];
    }
    if (this.isKnown(word)) return this.lookup(word, tag, stress, ctx);
    if (word.endsWith("s'") && this.isKnown(word.slice(0, -2) + "'s")) return this.lookup(word.slice(0, -2) + "'s", tag, stress, ctx);
    if (word.endsWith("'") && this.isKnown(word.slice(0, -1))) return this.lookup(word.slice(0, -1), tag, stress, ctx);
    if (this.names) {
      // A possessive is its owner and the ending, however the owner is said: "Beth's", "IKEA's", "NGO's", "the characters'".
      const owner = /^(.+?)(?:'s|(?<=s)')$/.exec(written)?.[1];
      const [ps, rating] = owner ? this.getWord(owner, tag, stress, ctx) : [null, null];
      if (ps !== null) return [written.endsWith("'s") ? this.s(ps) : ps, rating];
    }
    let stemmed: Result = [null, null];
    let plural = false; // the rule for a final s answered
    for (const [fn, st] of [[this.stemS, stress], [this.stemEd, stress], [this.stemIng, stress ?? 0.5]] as const) {
      stemmed = fn.call(this, word, tag, st, ctx);
      if (stemmed[0] !== null) {
        plural = fn === this.stemS;
        break;
      }
    }
    if (this.names && stemmed[0] !== null) stemmed = [voiced(word, stemmed[0]), stemmed[1]];
    // An acronym with an ending ("LEDs", "NGOs") is its letters and the ending: CMUdict has "ngos" as a word.
    if (stemmed[0] !== null && /^\p{Lu}{2,}\p{Ll}/u.test(word)) return stemmed;
    // In small letters a word that ends in s is the plural or verb form it looks like, and CMUdict has slips of
    // its own there ("venues" without its y, "reiterates" without its t). A capital may be a name ("Los",
    // "Torres"), and a short word something else: the "res" of "hi-res" is not "re" + s.
    if (plural && written === wl && wl.length > 4) return stemmed;
    // A word the main dictionaries lack, such as a name, is said as CMUdict has it. A stem rule's answer
    // stands only where CMUdict agrees on the consonants: "Los" is not "lo" + s, "Angeles" not "angel" + es.
    // The plural or possessive of a hand-corrected name is that name and the ending: "Imogen's", "fajitas".
    const owner = /^(.+?)(?:'s|s'|s)$/.exec(word)?.[1];
    if (stemmed[0] !== null && owner && this.fixed(owner) !== null) return stemmed;
    const named = this.named(word.toLowerCase());
    if (named.length && (stemmed[0] === null || !named.some((ps) => skeleton(ps) === skeleton(stemmed[0]!)))) return [applyStress(named[0], stress), 2];
    return stemmed;
  }

  /** CMUdict's pronunciations of a word (lower case); of a plural or possessive it lacks, those of the word before the s. */
  named(word: string): string[] {
    if (!this.names || !/^[a-z]+(?:'[a-z]+)*'?$/.test(word)) return [];
    const found = this.names.find(word);
    if (found.length) return found.map((ps) => voiced(word, ps));
    const owner = /^(.+?)(?:'s|s'|s)$/.exec(word)?.[1];
    return owner && owner.length > 2 ? this.names.find(owner).map((ps) => voiced(word, this.s(ps)!)) : [];
  }

  /** Is the word (lower case) an ordinary one: in the main dictionaries, or an -s, -ed, -ing form of one that is? Not a short one: "AWS" is not "aw" + s. */
  plain(word: string): boolean {
    return this.gold(word) !== undefined || this.silver(word) !== undefined ||
      (word.length > 4 && [this.stemS, this.stemEd, this.stemIng].some((fn) => fn.call(this, word, null, null, null)[0] !== null));
  }

  static isCurrency(word: string): boolean {
    if (!word.includes(".")) return true;
    if (word.split(".").length > 2) return false;
    return word.split(".")[1].length < 3;
  }

  getNumber(word: string, currency: string | null, isHead: boolean, numFlags: string): Result {
    const suffix = /[a-z']+$/.exec(word)?.[0] ?? null;
    if (suffix) word = word.slice(0, -suffix.length);
    const result: [string, number][] = [];
    const push = (r: Result) => result.push([r[0] as string, r[1] as number]);
    if (word.startsWith("-")) {
      push(this.lookup("minus", null, null, null));
      word = word.slice(1);
    }
    const extendNum = (num: string, first = true, escape = false) => {
      const splits = (escape ? num : cardinal(parseInt(num, 10))).split(/[^a-z]+/);
      // British speech keeps the "and" of a number: "two thousand and nine", "a hundred and five".
      const and = numFlags.includes("&") || (this.british && this.names !== null);
      splits.forEach((w, i) => {
        if (w !== "and" || and) {
          if (first && i === 0 && splits.length > 1 && w === "one" && numFlags.includes("a")) result.push(["ə", 4]);
          else push(this.lookup(w, null, w === "point" ? -2 : null, null));
        } else if (w === "and" && numFlags.includes("n") && result.length) {
          result[result.length - 1][0] += "ən";
        }
      });
    };
    if (isDigit(word) && suffix !== null && ORDINALS.has(suffix)) {
      extendNum(ordinal(parseInt(word, 10)), true, true);
    } else if (!result.length && word.length === 4 && !CURRENCIES.has(currency!) && isDigit(word)) {
      extendNum(year(parseInt(word, 10)), true, true);
    } else if (!isHead && !word.includes(".")) {
      const num = word.replaceAll(",", "");
      if (num[0] === "0" || num.length > 3) {
        for (const n of num) extendNum(n, false);
      } else if (num.length === 3 && !num.endsWith("00")) {
        extendNum(num[0]);
        if (num[1] === "0") {
          push(this.lookup("O", null, -2, null));
          extendNum(num[2], false);
        } else {
          extendNum(num.slice(1), false);
        }
      } else {
        extendNum(num);
      }
    } else if (word.split(".").length > 2 || !isHead) {
      let first = true;
      for (const num of word.replaceAll(",", "").split(".")) {
        if (!num) {
          // nothing
        } else if (num[0] === "0" || (num.length !== 2 && [...num.slice(1)].some((n) => n !== "0"))) {
          for (const n of num) extendNum(n, false);
        } else {
          extendNum(num, first);
        }
        first = false;
      }
    } else if (CURRENCIES.has(currency!) && Lexicon.isCurrency(word)) {
      const units = CURRENCIES.get(currency!)!;
      let pairs = word.replaceAll(",", "").split(".").slice(0, 2)
        .map((num, i): [number, string] => [num ? parseInt(num, 10) : 0, units[i]]);
      if (pairs.length > 1) {
        if (pairs[1][0] === 0) pairs = pairs.slice(0, 1);
        else if (pairs[0][0] === 0) pairs = pairs.slice(1);
      }
      pairs.forEach(([num, unit], i) => {
        if (i > 0) push(this.lookup("and", null, null, null));
        extendNum(String(num), i === 0);
        const plural = Math.abs(num) !== 1 && unit !== "pence" && !(numFlags.includes("1") && pairs.length === 1);
        push(plural ? this.stemS(unit + "s", null, null, null) : this.lookup(unit, null, null, null));
      });
    } else {
      let text: string;
      if (isDigit(word)) text = cardinal(parseInt(word, 10));
      else if (!word.includes(".")) {
        const n = parseInt(word.replaceAll(",", ""), 10);
        text = suffix !== null && ORDINALS.has(suffix) ? ordinal(n) : cardinal(n);
      } else {
        const w = word.replaceAll(",", "");
        text = w[0] === "." ? "point " + [...w.slice(1)].map((n) => cardinal(Number(n))).join(" ") : floatWords(w);
      }
      extendNum(text, true, true);
    }
    if (!result.length) return [null, null];
    const ps = result.map(([p]) => p).join(" ");
    const rating = Math.min(...result.map(([, r]) => r));
    if (suffix === "s" || suffix === "'s") return [this.s(ps), rating];
    if (suffix === "ed" || suffix === "'d") return [this.ed(ps), rating];
    if (suffix === "ing") return [this.ing(ps), rating];
    return [ps, rating];
  }

  appendCurrency(ps: string, currency: string | null, singular = false): string {
    if (!currency) return ps;
    const unit = CURRENCIES.get(currency);
    const name = !unit ? null : singular ? this.lookup(unit[0], null, null, null)[0] : this.stemS(unit[0] + "s", null, null, null)[0];
    return name ? `${ps} ${name}` : ps;
  }

  static isNumber(word: string, isHead: boolean): boolean {
    if (![...word].some((c) => isDigit(c))) return false;
    for (const s of ["ing", "'d", "ed", "'s", "st", "nd", "rd", "th", "s"]) {
      if (word.endsWith(s)) {
        word = word.slice(0, -s.length);
        break;
      }
    }
    return [...word].every((c, i) => isDigit(c) || c === "," || c === "." || (isHead && i === 0 && c === "-"));
  }

  call(tk: MToken, ctx: Context): Result {
    const word = (tk.alias ?? tk.text).replace(/[‘’]/g, "'").normalize("NFKC");
    const stress = isLower(word) ? null : isUpper(word) ? 2 : 0.5;
    if (tk.reading) return [applyStress(applyStress(tk.reading.phonemes, stress), tk.stress), 4];
    const [ps, rating] = this.getWord(word, tk.tag, stress, ctx);
    if (ps !== null) return [applyStress(this.appendCurrency(ps, tk.currency, tk.numFlags.includes("1")), tk.stress), rating];
    if (Lexicon.isNumber(word, tk.isHead)) {
      const [nps, nrating] = this.getNumber(word, tk.currency, tk.isHead, tk.numFlags);
      return [applyStress(nps, tk.stress), nrating];
    }
    return [null, null];
  }
}

function parentTag(tag: string | null): string | null {
  if (tag === null) return null;
  if (tag.startsWith("VB")) return "VERB";
  if (tag.startsWith("NN")) return "NOUN";
  if (tag.startsWith("ADV") || tag.startsWith("RB")) return "ADV";
  if (tag.startsWith("ADJ") || tag.startsWith("JJ")) return "ADJ";
  return tag;
}

// ----------------------------------------------------------------------------- tokenizer (spaCy's English rules)

// Tokenizer exceptions from spaCy's English model that stay one token.
const ABBREVIATIONS = new Set((
  "a.m. p.m. e.g. E.g. E.G. i.e. I.e. I.E. vs. v.s. Mr. Mrs. Ms. Dr. St. Mt. Jr. Prof. Gen. Gov. Rep. Sen. Rev. Adm. " +
  "Bros. Co. co. Corp. Inc. Ltd. Messrs. Ph.D. D.C. N.C. N.D. N.H. N.J. N.M. N.Y. S.C. Jan. Feb. Mar. Apr. Jun. Jul. " +
  "and/or Aug. Sep. Sept. Oct. Nov. Dec. Ak. Ala. Ariz. Ark. Calif. Colo. Conn. Del. Fla. Ga. Ia. Id. Ill. Ind. Kan. Kans. " +
  "Ky. La. Mass. Md. Mich. Minn. Miss. Mo. Mont. Neb. Nebr. Nev. Okla. Ore. Pa. Tenn. Va. Wash. Wis."
).split(" ").concat([..."abcdefghijklmnopqrstuvwxyz"].map((c) => c + ".")));

const PREFIX = /^(?:[§%=—–…,:;!?¿¡()[\]{}<>_#*&'"”“`‘´’‚„»«$£€¥]|\+(?![0-9])|\.\.+)/;
const SUFFIX = new RegExp(
  "(?:[…,:;!?¿¡()[\\]{}<>_#*&'\"”“`‘´’‚„»«—–]|\\.\\.+|['’][sS]|(?<=[0-9])\\+|(?<=[0-9])[$£€¥]" +
  "|(?<=[0-9])(?:km|m|dm|cm|mm|ha|nm|yd|in|ft|kg|g|mg|t|lb|oz|m/s|km/h|kmh|mph|hPa|Pa|mbar|mb|MB|kb|KB|gb|GB|tb|TB|T|G|M|K|%)" +
  "|(?<=[0-9\\p{Ll}%²³'\"”“`‘´’)\\]}])\\.|(?<=\\p{Lu}\\p{Lu})\\.)$", "u");
const INFIX = new RegExp(
  "\\.\\.+|…|(?<=[0-9])[+\\-*^](?=[0-9-])|(?<=\\p{Ll})\\.(?=\\p{Lu})|(?<=\\p{L}),(?=\\p{L})" +
  "|(?<=[\\p{L}0-9])(?:---|--|——|[-–—~])(?=\\p{L})|(?<=[\\p{L}0-9])[:<>=/](?=\\p{L})", "gu");
const URL = /^(?:[A-Za-z][\w+.-]*:\/\/)?(?:[^\s@]+@)?(?:[\p{L}0-9](?:[\p{L}0-9_-]{0,62}[\p{L}0-9])?\.)+\p{Ll}{2,63}(?::\d{2,5})?(?:[/?#]\S*)?$/u;

// Splits one whitespace-free chunk the way spaCy's tokenizer does (_split_affixes + _attach_tokens).
function splitChunk(chunk: string): string[] {
  if (ABBREVIATIONS.has(chunk)) return [chunk];
  const prefixes: string[] = [], suffixes: string[] = [];
  let s = chunk;
  let lastLength = -1;
  while (s && s.length !== lastLength && !ABBREVIATIONS.has(s)) {
    lastLength = s.length;
    const pre = PREFIX.exec(s)?.[0] ?? "";
    if (pre && ABBREVIATIONS.has(s.slice(pre.length))) {
      prefixes.push(pre);
      s = s.slice(pre.length);
      break;
    }
    const sm = SUFFIX.exec(s.slice(pre.length));
    const suf = sm ? sm[0] : "";
    if (suf && ABBREVIATIONS.has(s.slice(0, -suf.length))) {
      suffixes.push(suf);
      s = s.slice(0, -suf.length);
      break;
    }
    if (pre && suf && pre.length + suf.length <= s.length) {
      s = s.slice(pre.length, -suf.length);
      prefixes.push(pre);
      suffixes.push(suf);
    } else if (pre) {
      s = s.slice(pre.length);
      prefixes.push(pre);
    } else if (suf) {
      s = s.slice(0, -suf.length);
      suffixes.push(suf);
    }
  }
  const middle: string[] = [];
  if (s && (ABBREVIATIONS.has(s) || URL.test(s))) middle.push(s);
  else if (s) {
    let start = 0;
    for (const m of s.matchAll(INFIX)) {
      if (m.index === 0) continue;
      if (m.index !== start) middle.push(s.slice(start, m.index));
      if (m[0]) middle.push(m[0]);
      start = m.index + m[0].length;
    }
    if (start < s.length) middle.push(s.slice(start));
  }
  return [...prefixes, ...middle, ...suffixes.reverse()];
}

export function tokenize(text: string): { text: string; whitespace: string }[] {
  const out: { text: string; whitespace: string }[] = [];
  for (const chunk of text.split(" ").filter(Boolean)) {
    for (const t of splitChunk(chunk)) out.push({ text: t, whitespace: "" });
    out[out.length - 1].whitespace = " ";
  }
  if (out.length) out[out.length - 1].whitespace = "";
  return out;
}

// ----------------------------------------------------------------------------- part-of-speech guesses
//
// en.py reads spaCy's Penn Treebank tags only where the table says; every other token is tagged
// "" (no tag), which makes the lexicon use DEFAULT pronunciations. "prev" is the previous word,
// skipping adverbs such as "not", "just", "never".
//
//   token                        tag guessed                                   en.py uses it for
//   ---------------------------  --------------------------------------------  ---------------------------------
//   , . ! ? ; : … ( ) “ ” $ £ €  , . : -LRB- -RRB- `` '' $                     punctuation tokens and phonemes
//   " (straight)                 `` after a space or opening bracket, else ''  “ vs ”
//   ' (straight)                 POS after a word in s; '' closing a word;     ' is usually not a quote
//                                `` opening after punctuation; else none
//   - inside a word / spaced     HYPH / :  (– always :)                        a spaced dash is read "—"
//   #                            $ before a word (silent), NN alone            "#" alone goes to espeak
//   . after Lt, No, Col... mid-  NNP                                           the period stays in the word
//   sentence
//   e-mail address at .com/.org  ADD                                           "." read "dot"
//   digits, number words         CD                                            the number a currency binds to
//   a                            DT before a word, else NN                     ɐ vs ˈA
//   am                           NN after a number, else VBP                   "7 am" spelled out
//   I                            PRP                                           ˌI
//   by                           RB at a phrase end, else IN                   bˈI
//   in                           RP at a phrase end or after fold/stir/plug/   ˈɪn vs ɪn
//                                ...; else IN
//   that                         IN after verbs of saying/knowing; WDT after   ðæt vs ðˈæt
//                                a noun-like word; else DT
//   used                         VBD before "to" unless after be/have          jˈust vs jˈuzd
//   word with two readings       left to heteronyms.ts (see `core`)            the VERB/NOUN/ADJ entries
//   word in -ed / -ing / -s      VBD / VBG / VBZ; JJ / NN / NNS after a        stem lookups of heteronyms
//                                determiner or preposition
//   ALL-CAPS word                NNP unless a function word (NOT, THE, ...)    acronyms spelled out
//   Capitalised word             NNP mid-sentence, or when the lexicon         names kept as written
//                                does not know it

const DETERMINERS = new Set("a an the this these those every each another some any no all both either neither my your his her its our their whose".split(" "));
const SUBJECTS = new Set("i you we they he she it who".split(" "));
const MODALS = new Set("will would can could shall should may might must 'll 'd do does did don't doesn't didn't won't can't couldn't wouldn't shouldn't".split(" "));
const BE = new Set("am is are was were be been being 's 're 'm i'm you're we're they're he's she's it's that's".split(" "));
const HAVE = new Set("have has had having 've i've you've we've they've".split(" "));
const ADVERBS = new Set("not never always often usually sometimes also just still already even only really very quite rather soon".split(" "));
const PREPOSITIONS = new Set("of in on at by for with from about into onto over under after before between through during without within against among toward towards upon via per across behind beyond below above near inside outside around along".split(" "));
const THAT_COMPLEMENT = new Set((
  "so such now given except provided said say says saying know knew known knows think thought thinks believe believed believes " +
  "mean means meant show shows showed shown find found finds hope hoped feel felt notice noticed realize realized realise realised " +
  "claim claimed report reported announce announced suggest suggests suggested ensure ensures sure clear true likely possible " +
  "agree agreed decide decided explain explained argue argued insist insisted warn warned tell told see saw seen learn learned " +
  "discover discovered prove proved remember remembered forget forgot assume assumed expect expected fact idea news sign evidence chance"
).split(" "));
const FUNCTION_WORDS = [DETERMINERS, MODALS, BE, HAVE, ADVERBS, PREPOSITIONS, new Set(["and", "or", "but", "to"])];
const NOT_NOUNS = new Set("to like do does did and or but than me him us them".split(" "));
const PHRASE_END = new Set("to and or but at on with for from again now then here there too before after when if so as".split(" "));
const PARTICLE_VERBS = new Set("fold stir mix plug log sign fill tuck breathe".split(" "));
const NUMBER_WORDS = new Set([...SMALL, ...TENS.filter(Boolean), "hundred", "thousand", "million", "billion", "trillion", "dozen"]);
const PUNCT_TAG_OF = new Map(Object.entries({
  ",": ",", ".": ".", "!": ".", "?": ".", ";": ":", ":": ":", "…": ":", "—": ":", "–": ":", "-": ":", "--": ":",
  "(": "-LRB-", "[": "-LRB-", "{": "-LRB-", ")": "-RRB-", "]": "-RRB-", "}": "-RRB-",
  "“": "``", "‘": "``", "”": "''", "’": "''", $: "$", "£": "$", "€": "$", "*": "NFP",
}));

const isWord = (t: string | undefined) => t !== undefined && /[\p{L}0-9]/u.test(t);
// Titles written with a full stop that the tokenizer does not already keep whole.
const RANKS = new Set("Col Lt Sgt Cpl Pvt Maj Adm Cmdr Capt Supt Det Insp Hon Fr Br".split(" "));
// What the tokenizer keeps whole with its full stop and a sentence can still end with: a single letter, which
// could be an initial ("J. K. Rowling"), "4K.", "U.S.", "a.m.", "Inc.". Titles ("Dr."), "e.g." and "v." are not among them.
const CAN_END = /^(?:\d*\p{Lu}|[a-uw-z]|(?:\p{Lu}\.){1,3}\p{Lu}|[ap]\.m|Inc|Ltd|Co|Corp|Bros)\.$/u;
// After a time these go on with it: "9 a.m. Monday", "9 a.m. Eastern", "at 9 a.m. Christmas morning".
const AFTER_TIME = new Set(("Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September " +
  "October November December Eastern Central Mountain Pacific Atlantic Standard Daylight Local Summer Winter Coordinated Universal Christmas " +
  "Easter Thanksgiving Halloween Mass").split(" "));

/**
 * "We need a plan B. Then we leave.", "He moved to the U.S. It was 1998.": at the end of the text, and before
 * a word that opens a sentence, such a full stop is the sentence's too. After a time, so does any word with a
 * capital that a small word follows ("Doors open at 7 p.m. Admission is free."), unless it belongs to the time
 * ("9 a.m. Monday", "9 a.m. Tokyo time", "the 9 a.m. News is on"). "At 6 a.m. Maria gets up." is one sentence.
 */
function splitFinalStops(tokens: { text: string; whitespace: string }[]): { text: string; whitespace: string }[] {
  const lower = (j: number) => (tokens[j]?.text ?? "").toLowerCase();
  const opensSentence = (j: number) => j === 0 || /^[.!?…]$/.test(tokens[j - 1].text);
  return tokens.flatMap((t, i) => {
    const next = tokens[i + 1]?.text;
    if (!CAN_END.test(t.text) || (!t.whitespace && next !== undefined)) return [t];
    if (next !== undefined && /^[ap]\.m\.$/.test(t.text)) {
      const follows = tokens[i + 2]?.text ?? "";
      const opens = OPENERS.has(next) || (/^\p{Lu}\p{Ll}/u.test(next) && !AFTER_TIME.has(next) && /^(?:,|['’]?\p{Ll})/u.test(follows) && follows !== "time" && !DETERMINERS.has(lower(i - 2)));
      const lead = [i - 2, i - 3].some((j) => j >= 0 && opensSentence(j) && PREPOSITIONS.has(lower(j)));
      if (!opens || lead) return [t];
    } else if (next !== undefined && !OPENERS.has(next) && !(/^\p{Ll}\.$/u.test(t.text) && /^\p{Lu}/u.test(next))) return [t]; // a small letter is no initial
    return [{ text: t.text.slice(0, -1), whitespace: "" }, { text: ".", whitespace: t.whitespace }];
  });
}

// A word that could be a noun, judged from closed word classes and endings only.
function isNounish(w: string): boolean {
  return /^\p{L}+$/u.test(w) && ![DETERMINERS, SUBJECTS, MODALS, BE, HAVE, PREPOSITIONS, ADVERBS, NOT_NOUNS].some((s) => s.has(w)) &&
    !/(ed|ly)$/.test(w);
}

function tagWords(tokens: { text: string; whitespace: string }[], lex: Lexicon, headline?: Set<number>): string[] {
  const lower = tokens.map((t) => t.text.toLowerCase());
  const sentenceStart = (i: number) => i === 0 || /^[.!?…:"“”'‘’(]+$/.test(tokens[i - 1].text);
  // An ordinary word in capitals is shouted ("It WORKS!") or part of a line set in capitals ("FREE SHIPPING ON
  // ALL ORDERS"), not an acronym to spell. A word the dictionary also lists as an acronym (US, IT, WHO) is
  // read as the word only inside such a line. `headline` collects the words of those lines: they are read
  // without the extra stress a single shouted word gets.
  const capital = (i: number) => tokens[i] !== undefined && /\p{Lu}/u.test(tokens[i].text) && isUpper(tokens[i].text) && /^[\p{L}']+$/u.test(tokens[i].text);
  const listedAcronym = (i: number) => {
    const e = Object.hasOwn(lex.golds, tokens[i].text) ? lex.golds[tokens[i].text] : undefined;
    return e !== undefined && typeof e !== "string" && e.NOUN === null;
  };
  const ordinary = tokens.map((t, i) => capital(i) && (t.text.length > 1 || t.text === "I" || t.text === "A") && lex.plain(lower[i]));
  const inCapsLine = tokens.map((_, i) => {
    if (!headline || !ordinary[i]) return false;
    const neighbour = (step: number) => {
      const j = i + step;
      return ordinary[j] && tokens[j].text.length > 1 && !listedAcronym(j) && (step < 0 ? tokens[j].whitespace !== "" : tokens[i].whitespace !== "");
    };
    if (neighbour(-1) || neighbour(1)) return true;
    // a whole sentence in capitals: "WHO IS HE?"
    let from = i, to = i;
    while (from > 0 && !/^[.!?…]+$/.test(tokens[from - 1].text)) from--;
    while (to + 1 < tokens.length && !/^[.!?…]+$/.test(tokens[to + 1].text)) to++;
    const words = tokens.slice(from, to + 1).map((_, k) => from + k).filter((k) => isWord(tokens[k].text));
    return words.length > 1 && words.every((k) => ordinary[k]);
  });
  inCapsLine.forEach((yes, i) => yes && headline!.add(i));
  const shouted = (i: number) => headline !== undefined && ordinary[i] && (inCapsLine[i] || !listedAcronym(i));
  const isDict = (w: string) => {
    const e = lex.gold(w);
    return e !== undefined && typeof e !== "string" && !Object.hasOwn(e, "None");
  };
  const letter = (i: number) => tokens[i] !== undefined && /^[A-Z]$/.test(tokens[i].text);
  const lettered = (i: number) => {
    let from = i, to = i;
    while (letter(from - 1) && tokens[from - 1].whitespace) from--;
    while (letter(to + 1) && tokens[to].whitespace) to++;
    return to - from >= 2;
  };
  return tokens.map(({ text, whitespace }, i) => {
    const w = lower[i], next = lower[i + 1];
    let p = i - 1;
    while (p >= 0 && ADVERBS.has(lower[p])) p--;
    const prev = lower[p] ?? "";
    const atStart = sentenceStart(p + 1);
    const nextIsWord = isWord(next) || ((next === "-" || next === "#" || CURRENCIES.has(next)) && isWord(lower[i + 2]));
    const glued = i > 0 && !tokens[i - 1].whitespace;
    const gluedNext = !whitespace && i + 1 < tokens.length;
    const entry = lex.gold(w);

    if (!isWord(text)) {
      if (text === '"') return i === 0 || tokens[i - 1].whitespace || /^[(\[{“‘]$/.test(tokens[i - 1].text) ? "``" : "''";
      if (text === "'") {
        if (glued && /s$/i.test(tokens[i - 1].text) && !gluedNext) return "POS";
        if (lower[i - 1] === "n" || next === "n") return "CC";
        if (glued && (!gluedNext || !isWord(next))) return "''";
        return i > 0 && !isWord(tokens[i - 1].text) && !sentenceStart(i) ? "``" : "";
      }
      if (text === "-" && glued && gluedNext) return "HYPH";
      if (text === "#") return gluedNext ? "$" : "NN";
      // "No. 9" and "Lt. Col. Harris": the stop belongs to the abbreviation. After any other word it ends the sentence.
      if (text === "." && glued && gluedNext === false) {
        const before = tokens[i - 1].text, after = tokens[i + 1]?.text ?? "";
        if ((before === "No" && /^[0-9]/.test(after)) || (RANKS.has(before) && /^\p{Lu}/u.test(after))) return "NNP";
      }
      if (/^\.\.+$/.test(text)) return ":";
      return PUNCT_TAG_OF.get(text) ?? "";
    }
    if (/@.*\.(com|org|net|edu|gov)$/.test(text) && URL.test(text)) return "ADD";
    if (/[0-9]/.test(text) || NUMBER_WORDS.has(w)) return "CD";
    if (text.length > 1 && isUpper(text) && /\p{Lu}/u.test(text) && !FUNCTION_WORDS.some((s) => s.has(w)) && !shouted(i)) return "NNP";
    // "U S A", "A F A I K": three capital letters or more in a row are letters, an A or an I among them too
    if (headline && (text === "A" || text === "I") && lettered(i)) return "NN";
    // "Option A is cheaper", "from A to Z": a capital A inside a sentence, before a word no article stands before
    if (text === "A" && headline && !sentenceStart(i) && !inCapsLine[i] && (BE.has(next) || HAVE.has(next) || PREPOSITIONS.has(next) || /^(?:and|or|but|to|than)$/.test(next))) return "NN";
    if (w === "a") return nextIsWord ? "DT" : "NN";
    if (w === "am") return /[0-9]/.test(lower[i - 1] ?? "") ? "NN" : "VBP";
    if (text === "I") return "PRP";
    if (w === "to") return "TO";
    if (w === "by") return nextIsWord ? "IN" : "RB";
    if (w === "in") {
      const particle = !nextIsWord || PHRASE_END.has(next) || PARTICLE_VERBS.has(lower[i - 1]);
      return particle ? "RP" : "IN";
    }
    if (w === "vs" || w === "vs.") return "IN";
    if (DETERMINERS.has(w)) return "DT";
    if (w === "that") {
      if (THAT_COMPLEMENT.has(prev)) return "IN";
      return !nextIsWord || atStart || PREPOSITIONS.has(prev) || !isNounish(prev) ? "DT" : "WDT";
    }
    if (w === "used") return next === "to" && !BE.has(prev) && !HAVE.has(prev) ? "VBD" : "VBN";
    if (isDict(w)) return UNDECIDED; // said one way as a verb and another way otherwise: the chooser decides
    if (/^\p{Lu}/u.test(text) && !isUpper(text)) {
      return !sentenceStart(i) || (lex.gold(text) === undefined && lex.silver(text) === undefined) ? "NNP" : "";
    }
    const nominal = DETERMINERS.has(prev) || PREPOSITIONS.has(prev);
    if (/..ed$/.test(w)) return nominal ? "JJ" : BE.has(prev) || HAVE.has(prev) ? "VBN" : "VBD";
    if (/...ing$/.test(w)) return nominal ? "NN" : "VBG";
    if (/..[^s']s$/.test(w)) return nominal ? "NNS" : "VBZ";
    return "";
  });
}

// ----------------------------------------------------------------------------- espeak fallback

const E2M: [string, string][] = Object.entries({
  "ʔˌn\u0329": "ʔn", "ʔn\u0329": "ʔn", "a^ɪ": "I", "a^ʊ": "W", "d^ʒ": "ʤ", "e^ɪ": "A", e: "A", "t^ʃ": "ʧ", "ɔ^ɪ": "Y",
  "ə^l": "ᵊl", "ʲo": "jo", "ʲə": "jə", "ʲ": "", "ɚ": "əɹ", r: "ɹ", x: "k", ç: "k", ɐ: "ə", ɬ: "l", "\u0303": "",
}).sort((a, b) => b[0].length - a[0].length);

// The WebAssembly espeak-ng has no tie option; put back the ties misaki's mapping expects.
// "əl" (syllabic l) and "iə" are tied unless a vowel or stress mark follows.
function restoreTies(ps: string): string {
  return ps
    .replace(/([aeɔoə])([ɪʊə])/g, (m, a, b) => (/^(aɪ|aʊ|eɪ|ɔɪ|oʊ|əʊ)$/.test(a + b) ? `${a}^${b}` : m))
    .replace(/tʃ|dʒ/g, (m) => `${m[0]}^${m[1]}`)
    .replace(/([əi])([lə])(?![aeiouæɑɒɔəɛɜɪʊʌɐᵻˈˌ])/g, (m, a, b) => (a + b === "əl" || a + b === "iə" ? `${a}^${b}` : m));
}

// Python's phonemizer (preserve_punctuation=True) phonemizes the text between punctuation marks
// and puts the marks back; espeak-ng alone would drop them.
const MARKS = /(\s*(?:[;:!?¡¿—…"«»“”(){}[\]]|(?<![0-9])[.,]|[.,](?![0-9]))+\s*)+/g;

export async function espeak(text: string, british: boolean): Promise<string | null> {
  let out = "", last = 0;
  // Each chunk keeps its marks for espeak (they decide abbreviations such as "St.") and they are added back after.
  const chunk = async (s: string) => {
    if (s.trim()) out += ((await dep("phonemizer").phonemize(s, british ? "gmw/en" : "en-us")) as string[]).join(" ").trim();
  };
  for (const m of text.matchAll(MARKS)) {
    if (m.index > last) await chunk(text.slice(last, m.index + m[0].length));
    out = out.trimEnd() + m[0];
    last = m.index + m[0].length;
  }
  await chunk(text.slice(last));
  if (!out.trim()) return null;
  let ps = restoreTies(out.trim());
  for (const [a, b] of E2M) ps = ps.replaceAll(a, b);
  ps = ps.replace(/(\S)\u0329/g, "ᵊ$1").replaceAll("\u0329", "");
  if (british) {
    ps = ps.replaceAll("e^ə", "ɛː").replaceAll("iə", "ɪə").replaceAll("ə^ʊ", "Q");
  } else {
    ps = ps.replaceAll("o^ʊ", "O").replaceAll("ɜːɹ", "ɜɹ").replaceAll("ɜː", "ɜɹ").replaceAll("ɪə", "iə").replaceAll("ː", "");
  }
  return ps.replaceAll("o", "ɔ").replaceAll("ɾ", "T").replaceAll("ʔ", "t").replaceAll("^", "");
}

// ----------------------------------------------------------------------------- pipeline (en.G2P)

function mergeTokens(tokens: MToken[], unk?: string): MToken {
  const stresses = new Set(tokens.map((t) => t.stress).filter((s) => s !== null));
  const currencies = tokens.map((t) => t.currency).filter((c): c is string => c !== null).sort();
  const ratings = tokens.map((t) => t.rating);
  let phonemes: string | null = null;
  if (unk !== undefined) {
    phonemes = "";
    for (const t of tokens) {
      if (t.prespace && phonemes && !/\s$/.test(phonemes) && t.phonemes) phonemes += " ";
      phonemes += t.phonemes ?? unk;
    }
  }
  const weight = (t: MToken) => [...t.text].reduce((n, c) => n + (c === c.toLowerCase() ? 1 : 2), 0);
  const tagged = tokens.reduce((best, t) => (weight(t) > weight(best) ? t : best));
  const last = tokens[tokens.length - 1];
  return mtoken(tokens.slice(0, -1).map((t) => t.text + t.whitespace).join("") + last.text, tagged.tag, last.whitespace, {
    phonemes,
    isHead: tokens[0].isHead,
    stress: stresses.size === 1 ? [...stresses][0] : null,
    currency: currencies.length ? currencies[currencies.length - 1] : null,
    numFlags: [...new Set(tokens.flatMap((t) => [...t.numFlags]))].sort().join(""),
    prespace: tokens[0].prespace,
    rating: ratings.includes(null) ? null : Math.min(...(ratings as number[])),
    as: tokens.find((t) => t.as !== null)?.as ?? null,
    reading: tokens.length === 1 ? tokens[0].reading : null,
    parts: tokens.flatMap((t) => (t.reading ? [[t.text, t.reading] as [string, Choice]] : t.parts)),
  });
}

type Feature = number | string;

function preprocess(input: string): { text: string; words: string[]; features: Map<number, Feature> } {
  const text = input.trimStart();
  let result = "", last = 0;
  const words: string[] = [];
  const features = new Map<number, Feature>();
  const split = (s: string) => s.split(/\s+/).filter(Boolean);
  for (const m of text.matchAll(LINK)) {
    result += text.slice(last, m.index);
    words.push(...split(text.slice(last, m.index)));
    let f: string = m[2];
    let feature: Feature | null = null;
    if (isDigit(f.slice(f[0] === "-" || f[0] === "+" ? 1 : 0))) feature = parseInt(f, 10);
    else if (f === "0.5" || f === "+0.5") feature = 0.5;
    else if (f === "-0.5") feature = -0.5;
    else if (f.length > 1 && f[0] === "/" && f.endsWith("/")) feature = "/" + f.slice(1).replace(/\/+$/, "");
    else if (f.length > 1 && f[0] === "#" && f.endsWith("#")) feature = "#" + f.slice(1).replace(/#+$/, "");
    else if (f.length > 1 && f[0] === "=") feature = "=" + f.slice(1).trim(); // say it as these words
    if (feature !== null) features.set(words.length, feature);
    result += m[1];
    words.push(m[1]);
    last = m.index + m[0].length;
  }
  if (last < text.length) {
    result += text.slice(last);
    words.push(...split(text.slice(last)));
  }
  return { text: result, words, features };
}

function retokenize(tokens: MToken[]): (MToken | MToken[])[] {
  const words: (MToken | MToken[])[] = [];
  let currency: string | null = null;
  tokens.forEach((token, i) => {
    // a part of "last-minute" or "lead-free" keeps the reading chosen for it
    const parts = [...token.parts];
    const chosen = (text: string) => {
      if (text === token.text) return token.reading;
      const k = parts.findIndex(([part]) => part === text);
      return k < 0 ? null : parts.splice(k, 1)[0][1];
    };
    const tks = token.alias === null && token.phonemes === null
      ? [...token.text.matchAll(SUBTOKEN)].map((m) => mtoken(m[0], token.tag, "", { numFlags: token.numFlags, stress: token.stress, reading: chosen(m[0]) }))
      : [token];
    tks[tks.length - 1].whitespace = token.whitespace;
    tks.forEach((tk, j) => {
      if (tk.alias !== null || tk.phonemes !== null) {
        // already resolved
      } else if (tk.tag === "$" && CURRENCIES.has(tk.text)) {
        currency = tk.text;
        tk.phonemes = "";
        tk.rating = 4;
      } else if (tk.tag === ":" && (tk.text === "-" || tk.text === "–")) {
        tk.phonemes = "—";
        tk.rating = 3;
      } else if (PUNCT_TAGS.has(tk.tag) && ![...tk.text].every((c) => /[a-z]/.test(c.toLowerCase()))) {
        tk.phonemes = PUNCT_TAG_PHONEMES.get(tk.tag) ?? [...tk.text].filter((c) => PUNCTS.has(c)).join("");
        tk.rating = 4;
      } else if (currency !== null) {
        if (tk.tag !== "CD") currency = null;
        else if (j + 1 === tks.length && (i + 1 === tokens.length || tokens[i + 1].tag !== "CD")) tk.currency = currency;
      } else if (j > 0 && j < tks.length - 1 && tk.text === "2" && isAlpha(tks[j - 1].text.slice(-1) + tks[j + 1].text[0])) {
        tk.alias = "to";
      }
      const lastWord = words[words.length - 1];
      if (tk.alias !== null || tk.phonemes !== null) words.push(tk);
      else if (Array.isArray(lastWord) && !lastWord[lastWord.length - 1].whitespace) {
        tk.isHead = false;
        lastWord.push(tk);
      } else {
        words.push(tk.whitespace ? tk : [tk]);
      }
    });
  });
  return words.map((w) => (Array.isArray(w) && w.length === 1 ? w[0] : w));
}

function tokenContext(ctx: Context, ps: string | null, token: MToken): Context {
  let vowel = ctx.futureVowel;
  for (const c of ps ?? "") {
    if (VOWELS.has(c) || CONSONANTS.has(c) || NON_QUOTE_PUNCTS.has(c)) {
      vowel = NON_QUOTE_PUNCTS.has(c) ? null : VOWELS.has(c);
      break;
    }
  }
  const futureTo = token.text === "to" || token.text === "To" || (token.text === "TO" && (token.tag === "TO" || token.tag === "IN"));
  return { futureVowel: vowel, futureTo };
}

function resolveTokens(tokens: MToken[], apart?: MToken[][] | null): void {
  const text = tokens.slice(0, -1).map((t) => t.text + t.whitespace).join("") + tokens[tokens.length - 1].text;
  const kinds = new Set([...text].filter((c) => !SUBTOKEN_JUNKS.has(c)).map((c) => (isAlpha(c) ? 0 : isDigit(c) ? 1 : 2)));
  const prespace = text.includes(" ") || text.includes("/") || kinds.size > 1;
  tokens.forEach((tk, i) => {
    if (tk.phonemes === null) {
      if (i === tokens.length - 1 && NON_QUOTE_PUNCTS.has(tk.text)) {
        tk.phonemes = tk.text;
        tk.rating = 3;
      } else if ([...tk.text].every((c) => SUBTOKEN_JUNKS.has(c))) {
        tk.phonemes = "";
        tk.rating = 3;
      }
    } else if (i > 0) {
      tk.prespace = prespace;
    }
  });
  if (prespace) return;
  if (apart) {
    // each part is stressed as the word it is, with a space before it
    apart.forEach((part, k) => {
      resolveTokens(part);
      if (k > 0) part.find((tk) => tk.phonemes)!.prespace = true;
    });
    return;
  }
  let indices = tokens.flatMap((tk, i): [number, number, number][] =>
    tk.phonemes ? [[tk.phonemes.includes(PRIMARY) ? 1 : 0, stressWeight(tk.phonemes), i]] : []);
  if (indices.length === 2 && tokens[indices[0][2]].text.length === 1) {
    const tk = tokens[indices[1][2]];
    tk.phonemes = applyStress(tk.phonemes, -0.5);
    return;
  }
  if (indices.length < 2 || indices.reduce((n, [b]) => n + b, 0) <= Math.floor((indices.length + 1) / 2)) return;
  indices = indices.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).slice(0, Math.floor(indices.length / 2));
  for (const [, , i] of indices) tokens[i].phonemes = applyStress(tokens[i].phonemes, -0.5);
}

// An ending that a hyphen joins to its word: "DJ-ing", "OK-ed".
const ENDINGS = /^(?:s|es|d|ed|er|ers|ing|ish|ism|ist|ness|y)$/i;

/**
 * The parts of a compound that has an acronym said as letters: "CI-green", "AI-powered", "X-API-Key". Each is
 * said as a word of its own, as it is without the hyphens. Run into one word, the letters are hurried and
 * lose their stresses to the word beside them, or that word is said like an ending of theirs. `units` are
 * the spans of `tokens` that the lexicon knew as one word. Null for any other compound.
 */
function wordsApart(tokens: MToken[], units: [number, number][], lexicon: Lexicon): MToken[][] | null {
  const text = (from: number, to: number) => tokens.slice(from, to).map((t) => t.text).join("");
  if (!units.some(([from, to]) => lexicon.lettered(text(from, to), tokens[from].phonemes))) return null;
  const parts: MToken[][] = [[]];
  tokens.forEach((tk, i) => {
    if (/^[-_]+$/.test(tk.text) && !units.some(([from, to]) => from <= i && i < to)) parts.push([]);
    else parts[parts.length - 1].push(tk);
  });
  const words = parts.filter((part) => part.some((tk) => tk.phonemes));
  return words.length < 2 || words.some((part) => ENDINGS.test(part.map((tk) => tk.text).join(""))) ? null : words;
}

// Map each spaCy-like token to the whitespace word (or link) of preprocess() it overlaps, as spaCy's Alignment does.
function applyFeatures(text: string, words: string[], tokens: MToken[], features: Map<number, Feature>, said: Map<number, string>): void {
  const wordSpans: [number, number][] = [];
  let pos = 0;
  for (const w of words) {
    const start = text.indexOf(w, pos);
    wordSpans.push([start, start + w.length]);
    pos = start + w.length;
  }
  // A full stop right after a link is the sentence's, even where the tokenizer has tied it to the word ("St.").
  const linkEnds = new Set([...features.keys()].map((k) => wordSpans[k][1]));
  pos = 0;
  for (let j = 0; j < tokens.length; j++) {
    const t = tokens[j];
    pos = text.indexOf(t.text, pos) + t.text.length;
    if (t.text.length > 1 && t.text.endsWith(".") && linkEnds.has(pos - 1)) {
      tokens.splice(j, 1, { ...t, text: t.text.slice(0, -1), whitespace: "" }, mtoken(".", ".", t.whitespace));
      pos--;
    }
  }
  const tokenSpans: [number, number][] = [];
  pos = 0;
  for (const t of tokens) {
    const start = text.indexOf(t.text, pos);
    tokenSpans.push([start, start + t.text.length]);
    pos = start + t.text.length;
  }
  for (const [k, v] of features) {
    const [ws, we] = wordSpans[k];
    tokenSpans.map(([ts, te], j) => (ts < we && te > ws ? j : -1)).filter((j) => j >= 0).forEach((j, i) => {
      const tk = tokens[j];
      if (typeof v === "number") tk.stress = v;
      else if (v.startsWith("/")) {
        tk.isHead = i === 0;
        tk.phonemes = i === 0 ? v.replace(/^\/+/, "") : "";
        tk.rating = 5;
        if (i === 0) tk.as = said.get(k) ?? null;
      } else if (v.startsWith("#")) tk.numFlags = v.replace(/^#+/, "");
    });
  }
}

const UNK = "❓";
const UNDECIDED = "?";
const PUNCT_ONLY = /^[;:,.!?—…"“”()\s]*$/;

/**
 * `faithful` leaves out what this module adds to misaki's behaviour (the readings of spoken.ts, the names, the
 * handling of capitals and full stops): what remains is the port, which the tests compare with misaki itself.
 * Words with two readings are decided by heteronyms.ts either way.
 */
export async function createG2P(opts: { british?: boolean; dataDir: string; faithful?: boolean }): Promise<G2P> {
  const british = opts.british ?? false;
  const load = async (name: string) => JSON.parse(await readFile(join(opts.dataDir, `${british ? "gb" : "us"}_${name}.json`), "utf8")) as Dict;
  const [golds, silvers] = await Promise.all([load("gold"), load("silver")]);
  const cmudict = join(opts.dataDir, "cmudict.dict");
  if (!opts.faithful && !existsSync(cmudict)) throw new Error(`${cmudict} is missing: run "node scripts/setup.ts" again (this version reads names from one more dictionary, a 4 MB download)`);
  const lexicon = new Lexicon(british, golds, silvers, opts.faithful ? null : new Names(cmudict, british));
  const chooser = new Chooser(JSON.parse(await readFile(join(ASSETS, "heteronyms.json"), "utf8")), british);
  // A word with two readings: one of the chooser's own spellings, or a dictionary word that is said one way as a
  // verb (or noun, or adjective) and another way otherwise, which the tagger left undecided.
  const KEYS: Record<string, [string, string]> = { VERB: ["verb", "VB"], NOUN: ["noun", "NN"], ADJ: ["adjective", "JJ"] };
  const choose = (tokens: MToken[], texts: string[], i: number): void => {
    const tk = tokens[i];
    tk.reading = chooser.reading(texts, i);
    if (tk.tag !== UNDECIDED) return;
    tk.tag = "";
    if (tk.reading) return;
    const entry = lexicon.gold(tk.text.toLowerCase()) as Record<string, string | null>;
    const key = Object.keys(KEYS).find((k) => entry[k]);
    if (!key || !entry.DEFAULT || entry.DEFAULT === entry[key]) return;
    const [name, tag] = KEYS[key];
    const yes = chooser.keyed(texts, i, key);
    tk.tag = yes ? tag : "";
    const [is, otherIs] = yes ? [name, `not the ${name}`] : [`not the ${name}`, name];
    tk.reading = { phonemes: entry[yes ? key : "DEFAULT"]!, is, other: entry[yes ? "DEFAULT" : key]!, otherIs };
  };

  const fallback = async (tk: MToken): Promise<Result> => {
    if (!opts.faithful && /^[\p{Extended_Pictographic}\u200d\ufe0f\u{1f3fb}-\u{1f3ff}]+$/u.test(tk.text)) return ["", 3]; // an emoji is not read out
    // "NOVALUME's", "NOVALUMEs": the guesser drops an ending after capitals, so the word is guessed and the ending added
    const owned = opts.faithful ? null : /^(\p{Lu}{2,})['’]?s$/u.exec(tk.text);
    const ps = await espeak(owned ? owned[1] : tk.text, british);
    return ps === null ? [null, null] : [owned ? lexicon.s(ps) : ps, 1];
  };

  // Text that is not read as written (12:05, 5 km, pages 3-7) gets the words to say from spoken.ts, as a
  // [text](=words) link; a link that is already in the text is left alone.
  const withReadings = (text: string): string => {
    const links = [...text.matchAll(LINK)].map((m): [number, number] => [m.index, m.index + m[0].length]);
    let out = "", last = 0;
    for (const { start, end, say } of readings(text, british)) {
      const span = text.slice(start, end);
      if (start < last || end <= start || /[\s[\]]/.test(span) || /[()[\]]/.test(say) || !say.trim() || links.some(([a, b]) => start < b && end > a)) continue;
      out += `${text.slice(last, start)}[${span}](=${say.trim()})`;
      last = end;
    }
    return out + text.slice(last);
  };

  const g2p = async (input: string): Promise<G2PToken[]> => {
    const text = input.replace(/\s+/g, " ").trim();
    return core(opts.faithful ? text : withReadings(text));
  };

  const core = async (input: string): Promise<G2PToken[]> => {
    const { text, words, features } = preprocess(input);
    // [text](=words): the phonemes of the words, on the text's token.
    const said = new Map<number, string>();
    for (const [k, v] of features) {
      if (typeof v !== "string" || !v.startsWith("=")) continue;
      const say = v.slice(1).replace(LINK, "$1");
      said.set(k, say);
      features.set(k, "/" + (await core(say)).map((t) => t.phonemes + t.whitespace).join("").trim());
    }
    const raw = opts.faithful ? tokenize(text) : splitFinalStops(tokenize(text));
    const headline = new Set<number>();
    const tags = tagWords(raw, lexicon, opts.faithful ? undefined : headline);
    let tokens = raw.map((t, i) => mtoken(t.text, tags[i], t.whitespace, headline.has(i) ? { alias: t.text.toLowerCase() } : undefined));
    const texts = raw.map((t) => t.text);
    tokens.forEach((_, i) => choose(tokens, texts, i));
    if (features.size) applyFeatures(text, words, tokens, features, said);
    // names of several words whose parts are said differently on their own ("Des Moines")
    for (let i = 0; lexicon.phrases.size && i < tokens.length; i++) {
      for (const n of [3, 2]) {
        const span = tokens.slice(i, i + n);
        const ps = span.length === n && span.every((t, k) => t.phonemes === null && (k === n - 1 || t.whitespace === " ")) ? lexicon.phrases.get(span.map((t) => t.text.toLowerCase()).join(" ")) : undefined;
        if (!ps) continue;
        span.forEach((t, k) => ([t.phonemes, t.rating] = [ps[k], 4]));
        i += n - 1;
        break;
      }
    }
    tokens = tokens.reduce<MToken[]>((out, tk) => {
      out.push(out.length && !tk.isHead ? mergeTokens([out.pop()!, tk], UNK) : tk);
      return out;
    }, []);
    // "a $5 fee", "an $8 ticket": after the article the amount describes the next word, so the unit is singular
    if (!opts.faithful) tokens.forEach((tk, i) => {
      if (!/^an?$/i.test(tk.text) || !CURRENCIES.has(tokens[i + 1]?.text ?? "")) return;
      let last = i + 2;
      while (tokens[last + 1]?.tag === "CD") last++;
      if (tokens[last]?.tag === "CD" && tokens[last].whitespace && isWord(tokens[last + 1]?.text ?? "")) tokens[last].numFlags += "1";
    });
    const groups = retokenize(tokens);

    let ctx: Context = { futureVowel: null, futureTo: false };
    for (let i = groups.length - 1; i >= 0; i--) {
      const w = groups[i];
      if (!Array.isArray(w)) {
        if (w.phonemes === null) [w.phonemes, w.rating] = lexicon.call(w, ctx);
        if (w.phonemes === null) [w.phonemes, w.rating] = await fallback(w);
        ctx = tokenContext(ctx, w.phonemes, w);
        continue;
      }
      let left = 0, right = w.length, shouldFallback = false;
      const units: [number, number][] = []; // the spans that the lexicon knew as one word
      while (left < right) {
        const span = w.slice(left, right);
        const tk = span.some((t) => t.alias !== null || t.phonemes !== null) ? null : mergeTokens(span);
        const [ps, rating] = tk === null ? [null, null] : lexicon.call(tk, ctx);
        if (ps !== null) {
          w[left].phonemes = ps;
          w[left].rating = rating;
          for (const x of w.slice(left + 1, right)) {
            x.phonemes = "";
            x.rating = rating;
          }
          ctx = tokenContext(ctx, ps, tk!);
          units.push([left, right]);
          right = left;
          left = 0;
        } else if (left + 1 < right) {
          left++;
        } else {
          right--;
          const last = w[right];
          if (last.phonemes === null) {
            if ([...last.text].every((c) => SUBTOKEN_JUNKS.has(c))) {
              last.phonemes = "";
              last.rating = 3;
            } else {
              shouldFallback = true;
              break;
            }
          }
          left = 0;
        }
      }
      if (shouldFallback) {
        [w[0].phonemes, w[0].rating] = await fallback(mergeTokens(w));
        for (const x of w.slice(1)) {
          x.phonemes = "";
          x.rating = w[0].rating;
        }
      } else {
        resolveTokens(w, opts.faithful ? null : wordsApart(w, units, lexicon));
      }
    }

    return groups.map((w) => {
      const tk = Array.isArray(w) ? mergeTokens(w, UNK) : w;
      const phonemes = (tk.phonemes ?? "").replaceAll("ɾ", "T").replaceAll("ʔ", "t");
      const punctuation = !/[\p{L}\p{N}]/u.test(tk.text) && PUNCT_ONLY.test(phonemes);
      const chosen = tk.reading && tk.rating === 4 ? { chosen: { is: tk.reading.is, other: tk.reading.other.replaceAll("ɾ", "T").replaceAll("ʔ", "t"), otherIs: tk.reading.otherIs } } : {};
      const spelled = tk.rating === 3 && !opts.faithful && lexicon.doubtful(tk.text) ? { spelled: true as const } : {};
      return { text: tk.text, phonemes, whitespace: tk.whitespace, rating: punctuation ? null : tk.rating, ...(tk.as === null ? {} : { as: tk.as }), ...chosen, ...spelled };
    });
  };
  return Object.assign(g2p, { british });
}
