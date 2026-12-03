// Words with one spelling and several pronunciations: "lives", "read", "lead", "close", "wind", "record".
//
// Which one is meant shows in the words around it. `describer` turns those words into a list of strings; small
// linear models (assets/heteronyms.json, trained on labelled sentences) add up a weight per string. There is no
// tagger and no parser: closed word classes, a list of what common words usually are (noun, verb form,
// adjective), word endings and the nearby words themselves carry the signal.
//
//   shared   noun, verb or adjective, from the context alone
//   verb     "is this the verb?", one model for every word whose readings are a verb and a noun or adjective
//            (record, permit, presents...), including words it never saw in training
//   words    the spellings with a model of their own (bass, bow, lead, read, tear...), where the readings are
//            meanings and the topic decides
//   tail     the dictionary's other words with a reading per part of speech ("closer", "inside", "records"):
//            which question tells their readings apart, and how common the rarer reading is

const CLOSED: Record<string, string> = {
  TO: "to",
  DET: "a an the this that these those every each another some any no all both either neither such what which",
  POSS: "my your his her its our their whose",
  PRON: "i you we they he she it who there one",
  OBJ: "me him us them myself yourself himself herself itself ourselves themselves",
  MOD: "will would can could shall should may might must 'll 'd won't can't couldn't wouldn't shouldn't cannot",
  DO: "do does did don't doesn't didn't",
  BE: "am is are was were be been being 's 're 'm isn't aren't wasn't weren't",
  HAVE: "have has had having 've haven't hasn't hadn't",
  NEG: "not n't never",
  NUM: "two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion dozen",
  UH: "please",
  ADV: "always often usually sometimes also just still already even only really very quite rather soon so too then now again once ever almost nearly well more most less much how",
  PREP: "of in on at by for with from about into onto over under after before between through during without within against among toward towards upon via per across behind beyond below above near inside outside around along off out up down like until since than as",
  CONJ: "and or but nor yet",
  SUB: "if because although though while when whenever where wherever whether unless why whom",
};
// "we'll", "you're", "I've": the class of the verb that is attached, which is what the next word follows.
const ATTACHED: Record<string, string> = { ll: "MOD", d: "MOD", re: "BE", m: "BE", ve: "HAVE" };
const IS_AFTER = new Set("it he she that there what who here where how this everyone everybody someone somebody".split(" "));
const NOUN_END = /(?:tion|sion|ment|ness|ity|ance|ence|ship|ism|ist|age|ure|ery|dom|hood)s?$/;
const ADJ_END = /(?:ous|ful|ive|able|ible|ical|ic|ary|less|ish|al|ant|ent)$/;
const ENDS_SENTENCE = /^[.!?…]+$/;
const SKIPPED = new Set(["ADV", "NEG", "-ly", "RB"]);
const PAST = new Set("was were had did ago yesterday earlier previously formerly".split(" "));
const PRESENT = new Set("is are has have do does will can now today every always currently".split(" "));
// Where a clause ends, as far as single words show it.
const CLAUSE_END = new Set([",", ".", "SUB", "CONJ"]);
const CLAUSE_WORDS = new Set(["that", "which", "who", "whose", "what", "than"]);
// After these, a word that is sometimes a verb is a noun.
const NOUN_BEFORE = new Set(["DET", "POSS", "NUM", "JJ", "PREP"]);
// "Click Export", "hit Record", "the Close button": a button or key is named for what it does, so the word is the verb.
const PRESS = new Set("click tap press hit select choose".split(" "));
const DOES = new Set("animate close combine compress convert decrease delegate discard duplicate estimate export extract import increase insert invert invite isolate present read record refund reject resume separate transform use".split(" "));
/** The place of the word before (`by` -1) or after tokens[j], quotation marks aside. */
const beside = (tokens: string[], j: number, by: number): number => {
  do j += by;
  while (/^["“”‘’']+$/.test(tokens[j] ?? ""));
  return j;
};
const lowerAt = (tokens: string[], j: number): string => (tokens[j] ?? "").toLowerCase();
const isButton = (tokens: string[], i: number): boolean => {
  if (!/^\p{Lu}\p{Ll}/u.test(tokens[i])) return false;
  const before = beside(tokens, i, -1);
  const pressed = PRESS.has(lowerAt(tokens, before) === "on" ? lowerAt(tokens, beside(tokens, before, -1)) : lowerAt(tokens, before));
  return pressed || /^(?:button|key|icon)$/.test(lowerAt(tokens, beside(tokens, i, 1)));
};
// "winds gusting up to 40 miles an hour": what the wind does, so the word before it is the noun.
const BLOWS = /^(?:gust|blow|howl|whipp|lash|reach|topp|exceed|approach|eas|pick|dy|dropp|shift|strengthen)ing$/;
// "Wind from the north-east, rising": where it blows from. Without this a line of a log reads as an order to wind something.
const COMPASS = /^(?:north|south|east|west)/;

export interface Describer {
  /** The class of a word, as far as it shows without a tagger. `first`: it opens its sentence. */
  wordClass(token: string, first?: boolean): string;
  /**
   * What surrounds token `i`, as strings a linear model can weigh. The token's own spelling is not among them
   * (only its capital letter and its ending), so weights learned on one word carry over to another.
   */
  features(tokens: string[], i: number): string[];
}

/** `lexicon`: class -> the words that usually are of that class ("NN|VB" for a word that is often either). */
export function describer(lexicon: Record<string, string>): Describer {
  const closed = new Map<string, string>();
  for (const [name, words] of Object.entries(CLOSED)) for (const word of words.split(" ")) if (!closed.has(word)) closed.set(word, name);
  const usual = new Map<string, string>();
  for (const [name, words] of Object.entries(lexicon)) for (const word of words.split(" ")) usual.set(word, name);
  // Does a class stand for the verb of a clause? "1" yes, "m" maybe (the word is often something else), "0" no.
  const finite = new Map<string, string>([["MOD", "1"], ["DO", "1"], ["BE", "1"], ["HAVE", "1"], ["-ed", "1"]]);
  for (const name of Object.keys(lexicon)) {
    const parts = name.split("|");
    const verbal = parts.some((p) => p === "VB" || p === "VBZ" || p === "VBD");
    finite.set(name, !verbal ? "0" : parts.every((p) => /^VB[ZDN]?$/.test(p)) ? "1" : "m");
  }

  function wordClass(token: string, first = false): string {
    if (token === "<s>") return token;
    if (!/[\p{L}\p{N}]/u.test(token)) return token === "-" ? "-" : /^[.!?…]+$/.test(token) ? "." : /^[,;:—–-]+$/.test(token) ? "," : /^["“”‘’'()[\]]+$/.test(token) ? '"' : "sym";
    if (/\d/.test(token)) return "NUM";
    const lower = token.toLowerCase().replace(/[‘’]/g, "'");
    const known = closed.get(lower);
    if (known) return known;
    const attached = /^(.+?)(n't|'(?:ll|d|re|m|ve|s))$/.exec(lower);
    if (attached) {
      const [, base, tail] = attached;
      if (tail === "n't") return closed.get(base) ?? "MOD"; // mustn't, needn't
      if (tail !== "'s") return ATTACHED[tail.slice(1)];
      return base === "let" ? "MOD" : IS_AFTER.has(base) ? "BE" : "POSS"; // "let's go", "it's", "the firm's"
    }
    const capital = token !== lower;
    if (capital && token === token.toUpperCase() && token.length > 1) return "UP";
    if (capital && !first) return "Cap";
    const listed = usual.get(lower);
    if (listed) return listed;
    if (capital) return "Cap";
    if (lower.endsWith("ly")) return "-ly";
    if (lower.endsWith("ing")) return "-ing";
    if (lower.endsWith("ed")) return "-ed";
    if (NOUN_END.test(lower)) return "-N";
    if (ADJ_END.test(lower)) return "-J";
    if (/[^su]s$/.test(lower)) return "-s";
    return "w";
  }

  function features(tokens: string[], i: number): string[] {
    // the sentence the token is in
    let from = i;
    while (from > 0 && !ENDS_SENTENCE.test(tokens[from - 1])) from--;
    let to = i + 1;
    while (to < tokens.length && !ENDS_SENTENCE.test(tokens[to])) to++;
    const classes = new Map<number, string>();
    const classAt = (j: number) => {
      if (j < from || j >= to) return "<s>";
      if (!classes.has(j)) classes.set(j, j > from && /^['’]s$/i.test(tokens[j]) ? wordClass(`${tokens[j - 1]}'s`) : wordClass(tokens[j], j === from));
      return classes.get(j)!;
    };
    const word = (k: number) => (i + k < from || i + k >= to ? "<s>" : tokens[i + k].toLowerCase().replace(/\d+/g, "0"));
    const klass = (k: number) => classAt(i + k);

    const target = tokens[i];
    const out: string[] = [];
    if (target !== target.toLowerCase()) out.push(i === from ? "T=first" : target === target.toUpperCase() && target.length > 1 ? "T=upper" : "T=cap");
    const ending = /ing$/i.test(target) ? "ing" : /ed$/i.test(target) ? "ed" : /[^su]s$/i.test(target) ? "s" : /ate$/i.test(target) ? "ate" : "0";
    out.push(`S=${ending}`);
    for (const k of [-3, -2, -1, 1, 2, 3]) out.push(`w${k}=${word(k)}`, `c${k}=${klass(k)}`);
    out.push(`c-2c-1=${klass(-2)} ${klass(-1)}`, `c-1c1=${klass(-1)} ${klass(1)}`, `c1c2=${klass(1)} ${klass(2)}`, `w-1c1=${word(-1)} ${klass(1)}`, `c-1w1=${klass(-1)} ${word(1)}`, `w-2w-1=${word(-2)} ${word(-1)}`, `w1w2=${word(1)} ${word(2)}`);
    // the nearest word on each side that is not an adverb: "will not easily [tear]"
    let left = -1;
    while (i + left >= from && SKIPPED.has(klass(left))) left--;
    let right = 1;
    while (i + right < to && SKIPPED.has(klass(right))) right++;
    out.push(`l=${word(left)}`, `lc=${klass(left)}`, `r=${word(right)}`, `rc=${klass(right)}`, `lcrc=${klass(left)} ${klass(right)}`);
    // tense and topic: the rest of the sentence
    let past = 0;
    let present = 0;
    const seen = new Set<string>();
    for (let j = from; j < to; j++) {
      if (j === i) continue;
      const lower = tokens[j].toLowerCase();
      if (PAST.has(lower) || /^(?:-ed|VBD|VBD\|VBN)$/.test(classAt(j))) past++;
      if (PRESENT.has(lower)) present++;
      if (Math.abs(j - i) <= 10 && /^\p{L}{3,}$/u.test(lower) && !seen.has(lower) && !closed.has(lower)) {
        seen.add(lower);
        out.push(`b=${lower}`);
      }
    }
    out.push(`past=${Math.min(past, 2)}`, `pres=${Math.min(present, 2)}`);
    // Is there a verb elsewhere? "Bees [produce] honey" has none, so the word is the verb itself; "Local
    // [produce] tastes better" has one after it. Looked for in the sentence (v) and in the word's clause (k).
    const verbs = (a: number, b: number) => {
      let best = "0";
      for (let j = a; j < b; j++) {
        const f = j === i || (classAt(j) === "VB" && classAt(j - 1) === "TO") ? "0" : (finite.get(classAt(j)) ?? "0");
        if (f === "1") return "1";
        if (f === "m" && !NOUN_BEFORE.has(classAt(j - 1))) best = "m"; // "the trim", "warm water": a noun
      }
      return best;
    };
    const ends = (j: number) => CLAUSE_END.has(classAt(j)) || CLAUSE_WORDS.has(tokens[j].toLowerCase());
    let a = i;
    while (a > from && !ends(a - 1)) a--;
    let b = i + 1;
    while (b < to && !ends(b)) b++;
    const k = verbs(a, i) + verbs(i + 1, b);
    out.push(`v=${verbs(from, i)}${verbs(i + 1, to)}`, `k=${k}`, `k|S=${k} ${ending}`, `k|lc=${k} ${klass(left)}`, `k|rc=${k} ${klass(right)}`, `k|lc|S=${k} ${klass(left)} ${ending}`);
    return out;
  }

  return { wordClass, features };
}

interface Layer { bias: number; dense: number[]; weights: Record<string, number> }
interface Reading { us: string; gb: string; is: string }
export interface Model {
  /** Scores passed from one layer to the next are divided by this. */
  scale: number;
  lexicon: Record<string, string>;
  /** Per string: its weight for verb and for adjective, each against noun. */
  shared: { bias: [number, number]; weights: Record<string, [number, number]> };
  verb: Layer;
  /**
   * Two readings per spelling: the second is chosen when the total is above zero. Without weights of its own, the
   * verb layer decides (the second reading is then the verb); `alt` then says what the word is when it is not the
   * verb, if that is only a noun ("N": use) or only an adjective ("J": separate). `tense`: the readings are the
   * past and the present of one verb ("read"), so a helper verb before the word settles it.
   */
  words: Record<string, Partial<Layer> & { readings: [Reading, Reading]; tense?: boolean; alt?: string }>;
  /**
   * Per other word with a reading for one part of speech: the question that picks that reading, and what to add
   * to its answer for how common the reading is. V: is it the verb? n, a: is it not the verb? (the noun or
   * adjective of a word that is otherwise a verb: "refill", "incorporate") N: is it the noun? A: is it the
   * adjective, standing before a noun? (words that are otherwise adverbs or adjectives: "closer", "inside") A
   * third entry is `alt` as in `words`.
   */
  tail: Record<string, [question: string, add: number, alt?: string]>;
}

export interface Choice {
  phonemes: string;
  /** What the chosen reading is ("verb", "the metal"), and the reading that was not chosen. */
  is: string;
  other: string;
  otherIs: string;
}

export class Chooser {
  private describe: Describer;
  private model: Model;
  private british: boolean;

  constructor(model: Model, british: boolean) {
    this.model = model;
    this.british = british;
    this.describe = describer(model.lexicon);
  }

  /** `alt`: what the word can be besides a verb, if not both: "N" noun, "J" adjective. */
  private score(tokens: string[], i: number, alt?: string) {
    const f = this.describe.features(tokens, i);
    const { shared, verb, scale } = this.model;
    let [v, j] = shared.bias;
    for (const name of f) {
      const w = shared.weights[name];
      if (w) [v, j] = [v + w[0], j + w[1]];
    }
    const total = (layer: Layer, dense: number[]) => f.reduce((sum, name) => sum + (layer.weights[name] ?? 0), layer.bias) + layer.dense.reduce((sum, w, n) => sum + w * dense[n], 0);
    // each against the other two together: verb or not, adjective or not
    const odds = { verb: v - Math.log1p(Math.exp(j)), adjective: j - Math.log1p(Math.exp(v)), noun: -Math.log(Math.exp(v) + Math.exp(j)) };
    const s = [odds.verb / scale, odds.adjective / scale];
    const g = total(verb, [(alt === "N" ? v : alt === "J" ? v - j : odds.verb) / scale, s[1]]) / scale;
    return { f, s, g, total, odds };
  }

  /** The reading of tokens[i], if its spelling is one the model knows. */
  reading(tokens: string[], i: number): Choice | null {
    const key = tokens[i].toLowerCase();
    const entry = Object.hasOwn(this.model.words, key) ? this.model.words[key] : undefined;
    if (!entry) return null;
    const { f, s, g, total } = this.score(tokens, i, entry.alt);
    let second = (entry.weights ? total(entry as Layer, [...s, g]) : g) > 0;
    if (entry.tense) {
      // "to read", "will read", "did not read" are the present; "have read", "was read" the past. "I'd" is either.
      const left = f.find((name) => name.startsWith("lc="))!.slice(3);
      const word = f.find((name) => name.startsWith("l="))!.slice(2);
      if (left === "TO" || left === "DO" || (left === "MOD" && !/['’]d$/.test(word))) second = true;
      else if (left === "HAVE" || left === "BE") second = false;
    }
    if (DOES.has(key) && isButton(tokens, i)) second = true;
    const after = beside(tokens, i, 1);
    const next = lowerAt(tokens, after);
    const blowsFrom = (next === "from" || next === "out") && tokens.slice(after + 1, after + 5).some((token) => COMPASS.test(token.toLowerCase()));
    if ((key === "wind" || key === "winds") && (BLOWS.test(next) || blowsFrom)) second = false;
    const [chosen, other] = second ? [entry.readings[1], entry.readings[0]] : entry.readings;
    const dialect = this.british ? "gb" : "us";
    return { phonemes: chosen[dialect], is: chosen.is, other: other[dialect], otherIs: other.is };
  }

  /**
   * For any other word the dictionary says one way as a verb, noun or adjective (`key`: "VERB", "NOUN", "ADJ")
   * and another way otherwise: is tokens[i] that part of speech here?
   */
  keyed(tokens: string[], i: number, key: string): boolean {
    const word = tokens[i].toLowerCase();
    const [question, add, alt] = Object.hasOwn(this.model.tail, word) ? this.model.tail[word] : [key === "VERB" ? "V" : key === "NOUN" ? "n" : "a", 0];
    // A button is named for what it does here too: "Click Refresh", "hit Restart" (the nouns are "REE-fresh",
    // "REE-start"). A screen's refresh rate and a refresh token are said like the verb as well.
    if (question === "n" && /^re/.test(word) && !/[^s]s$/.test(word) && isButton(tokens, i)) return false;
    if (word === "refresh" && /^(?:rates?|buttons?|tokens?|cycles?|intervals?)$/.test(lowerAt(tokens, beside(tokens, i, 1)))) return false;
    const { f, g, odds } = this.score(tokens, i, alt);
    const verb = g * this.model.scale;
    if (question === "A") {
      // "a nearby town", "the inside lane": only directly before a noun or another adjective
      const next = f.find((name) => name.startsWith("c1="))!.slice(3);
      if (!(next.includes("NN") || next.includes("JJ") || next === "-N" || next === "-J" || next === "w")) return false;
    }
    const answer = question === "V" ? verb : question === "N" ? odds.noun : question === "A" ? odds.adjective : -verb;
    return answer + add > 0;
  }
}
