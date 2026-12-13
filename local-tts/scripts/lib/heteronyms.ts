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
// A subject that a question puts between a helper verb and its verb: "Have you ever read it?" (see `helper`).
const SUBJECTS = new Set("i you we they he she it anyone anybody someone somebody everyone everybody nobody".split(" "));
// Someone who is made to read: "I had him read it." "You" and "everyone" are made to read only where "have" has
// a subject or a helper of its own: "We'll have you read it.", and not "Have you read it?"
const MADE = new Set("me him her us them".split(" "));
const MADE_TOO = new Set("you anyone anybody someone somebody everyone everybody nobody".split(" "));
// What "you" do as a matter of course (see `routine`): how often ("you always told me" is as often the past),
// what is a state of mind or a remark and not a thing done, and the verbs whose past is spelled like the
// present, which show neither.
const OFTEN = new Set("usually often sometimes normally typically generally regularly rarely seldom".split(" "));
const TIMES = /^(?:time|morning|afternoon|evening|night|day|week|weekend|month|quarter|year|(?:mon|tues|wednes|thurs|fri|satur|sun)day)$/;
const STATES = new Set("know think see understand believe remember want need feel like love hate mean wish hope suppose guess doubt seem look sound have get say".split(" "));
const ALIKE = new Set("read let quit hurt bet bid fit shed split offset reset".split(" "));
// "If you read it, you would know.": not what is done either.
const SUPPOSED = /^(?:would|could|might|wouldn't|couldn't)$|['’]d$/;
// A command (see `command`): what tells of the past before it, what it can follow, and what starts a subject.
const TOLD = new Set([...PAST, "having"]);
const JOINS = /^(?:and|or|but)$/;
const NAMES = /^(?:DET|POSS|Cap|PRON|NUM|UP|NN|NNS)$/;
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
  /**
   * The tense that a helper verb gives tokens[i] as a verb, or null where none does. The present: "to read",
   * "will not read", "Did you read it?", "I'll have you read it." The past: "has read", "was read", "Have you
   * ever read it?"
   */
  helper(tokens: string[], i: number): "present" | "past" | null;
  /**
   * Is tokens[i] a command that names its object: "Finally, read its summary.", "Open it and read the diff."?
   * For a verb whose past is spelled like the verb itself, where a command is the present.
   */
  command(tokens: string[], i: number): boolean;
  /**
   * Is tokens[i] what "you" do as a matter of course, with other things that are done: "You read its summary
   * and merge the branch.", "Every morning you read the log."? For the same verbs as `command`.
   */
  routine(tokens: string[], i: number): boolean;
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

  /** The sentence token i is in (`from` up to `to`), and the class of each of its words: "<s>" outside it. */
  function sentence(tokens: string[], i: number) {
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
    return { from, to, classAt };
  }

  function features(tokens: string[], i: number): string[] {
    const { from, to, classAt } = sentence(tokens, i);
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

  /**
   * Does the word at j tell of the past ("finished", "wrote", "was", "yesterday"), or is it a participle after
   * its helper ("has finished", "is merged")? Neither are "the failed run" and "once merged". `start` is where
   * the sentence starts and `klass` gives the class of each of its words.
   */
  function tells(tokens: string[], j: number, start: number, klass: (j: number) => string): "past" | "participle" | null {
    const lower = (k: number) => tokens[k].toLowerCase();
    if (TOLD.has(lower(j))) return "past";
    const c = klass(j);
    if (!/VB[DN]|^-ed$/.test(c)) return null;
    let helper = j - 1;
    while (helper >= start && SKIPPED.has(klass(helper))) helper--;
    if (helper >= start && /^(?:HAVE|BE)$/.test(klass(helper))) return "participle";
    if (!/^(?:-ed|VBD|VBD\|VBN)$/.test(c)) return null; // "when done", "the written report"
    const named = j > start && (/^(?:DET|POSS|NUM|SUB)$/.test(klass(j - 1)) || lower(j - 1) === "once");
    return c === "VBD" || !named ? "past" : null;
  }

  /**
   * The helper stands before the word, adverbs aside ("will not easily read", "has not yet read"), or in a
   * question before the word's subject: "Did you read it?", "Have you ever read it?". After "do" and "is" the
   * word is what is done, not what is read: "All you do is read the summary." After "have" and the one who is
   * made to read, it is the verb itself: "I had him read it.", "We'll have you read the terms." Left open is
   * "I'd", which is "I had" or "I would".
   */
  function helper(tokens: string[], i: number): "present" | "past" | null {
    const { from, to, classAt } = sentence(tokens, i);
    const lower = (j: number) => (tokens[j] ?? "").toLowerCase();
    const back = (j: number) => {
      while (j >= from && (SKIPPED.has(classAt(j)) || lower(j) === "yet")) j--;
      return j;
    };
    const left = back(i - 1);
    const c = classAt(left);
    if (c === "TO" || c === "DO") return "present";
    if (c === "HAVE") return "past";
    if (c === "MOD") return /['’]d$/.test(lower(left)) ? null : "present";
    if (c === "BE") {
      const done = back(left - 1);
      return (classAt(done) === "DO" || lower(done) === "done") && !/^(?:by|as)$/.test(lower(i + 1)) ? "present" : "past";
    }
    const asks = back(left - 1);
    // "had them read by an expert": there the word is what is done to them
    if (MADE.has(lower(left))) return classAt(asks) === "HAVE" && lower(i + 1) !== "by" ? "present" : null;
    if (!SUBJECTS.has(lower(left))) return null;
    if (classAt(asks) === "DO") return "present";
    if (classAt(asks) !== "HAVE") return null;
    // "We have you read the terms.": the one who has it done stands before "have", or a helper of its own does.
    // "It" is as often what is read: "to have it read to me".
    const has = back(asks - 1);
    if (SUBJECTS.has(lower(has)) || /^(?:MOD|TO)$/.test(classAt(has))) return MADE_TOO.has(lower(left)) ? "present" : null;
    return (tokens[to] ?? "").includes("?") ? "past" : null;
  }

  /**
   * A command has three marks. The word opens a clause: adverbs aside it follows the start of the sentence or
   * of a quotation, a comma, or "and", "or", "but" ("please" before it settles the matter by itself). What it
   * acts on comes next, as a determiner, a possessive or a pronoun: "the poem, read aloud," is no command. And
   * nothing said before it is in the past: "She sat down, read the letter and wept." is a story, and so is
   * "Pickwick, the president, read the paper.", where commas set words off after a subject.
   */
  function command(tokens: string[], i: number): boolean {
    const { from, to, classAt } = sentence(tokens, i);
    const lower = (j: number) => tokens[j].toLowerCase();
    let left = i - 1;
    while (left >= from && SKIPPED.has(classAt(left))) left--;
    if (classAt(left) === "UH") return true; // "Please read on."
    // What is said starts with the sentence, or with a quotation that is still open at the word. The narrator's
    // words before the quotation are not part of it: 'She said, "Read it."'
    let start = from;
    const odd = tokens.slice(from, i).filter((t) => t === '"').length % 2 === 1;
    for (let j = left; j >= from; j--) {
      const opens = /^[“‘]$/.test(tokens[j]) || (tokens[j] === '"' && odd);
      if (opens) start = j + 1;
      if (opens || /^[”’"]$/.test(tokens[j])) break;
    }
    const klass = (j: number) => (j === start && j > from ? wordClass(tokens[j], true) : classAt(j));
    const joined = left >= start && JOINS.test(lower(left));
    if (left >= start && klass(left) !== "," && !joined) return false;
    let right = i + 1;
    while (right < to && SKIPPED.has(classAt(right))) right++;
    if (right >= to || !(/^(?:DET|POSS|OBJ)$/.test(classAt(right)) || lower(right) === "it")) return false;
    let commas = 0;
    let comma = -1; // the last one before the word
    for (let j = start; j < i; j++) {
      if (klass(j) !== ",") continue;
      commas++;
      comma = j;
    }
    for (let j = start; j < i; j++) {
      const told = tells(tokens, j, start, klass);
      // "Once it has finished, read its summary." is a command; in "I have received your letter and read it"
      // the word is a participle too
      if (told === "past" || (told === "participle" && joined && j > comma)) return false;
    }
    if (commas > 1 && !joined) {
      const first = klass(start);
      if (NAMES.test(first) || (first === "JJ" && klass(start + 1) !== ",")) return false;
    }
    return true;
  }

  /**
   * "You read the letter." tells of the past as readily as of the present. Here the word follows "you" in a
   * statement, what is read comes next as in a command, nothing in the sentence tells of the past or of what
   * would be, and one thing more shows a course of action. Its clause says how often it is done: "every
   * morning", "usually", "once a day". Or "you" do another thing, in the present and with a past that is
   * spelled otherwise: "and merge the branch", or a main clause like "You merge the branch." in this sentence
   * or the one before or after. A state of mind is no such thing: "You read the letter. You know what it says."
   */
  function routine(tokens: string[], i: number): boolean {
    const here = sentence(tokens, i);
    const { from, to, classAt } = here;
    const lower = (j: number) => (tokens[j] ?? "").toLowerCase();
    let left = i - 1;
    while (left >= from && SKIPPED.has(classAt(left))) left--;
    // "you just read", "you once read" and "you never read" are as often the past
    if (!/^(?:you|we|i|they)$/.test(lower(left)) || tokens.slice(left + 1, i).some((t) => /^(?:just|once|ever|never|already)$/i.test(t))) return false;
    // "many of you read it" is said of others, and "as if you read it" of nothing that is done
    if (lower(left - 1) === "of" || (/^(?:if|though)$/.test(lower(left - 1)) && lower(left - 2) === "as")) return false;
    let right = i + 1;
    while (right < to && SKIPPED.has(classAt(right))) right++;
    if (right >= to || !(/^(?:DET|POSS|OBJ)$/.test(classAt(right)) || lower(right) === "it")) return false;
    // A plain statement: "You come here and tell me this?" is no course of action.
    const plain = (s: typeof here) => {
      if ((tokens[s.to] ?? "").includes("?")) return false;
      for (let j = s.from; j < s.to; j++) if (j !== i && (tells(tokens, j, s.from, s.classAt) === "past" || SUPPOSED.test(lower(j)))) return false;
      return true;
    };
    if (!plain(here)) return false;
    // how often, in the word's own clause: from the word that opens it to its first comma or the next clause
    const opens = (j: number) => /^(?:SUB|CONJ)$/.test(classAt(j)) || CLAUSE_WORDS.has(lower(j));
    let a = left;
    while (a > from && !opens(a - 1)) a--;
    let b = right;
    while (b < to && classAt(b) !== "," && !opens(b)) b++;
    for (let j = a; j < b; j++) {
      const next = lower(j + 1);
      if (OFTEN.has(lower(j)) || (/^(?:every|each)$/.test(lower(j)) && TIMES.test(next)) || (/^(?:once|twice|times)$/.test(lower(j)) && /^(?:a|per)$/.test(next))) return true;
    }
    if (lower(left) !== "you") return false; // only an explicit habit settles "I read", "we read", "they read"
    // A thing done, in the present: "merge", "decide", and "check the diff" but not "its summary and review".
    const does = (s: typeof here, j: number, after: boolean) => {
      while (j < s.to && SKIPPED.has(s.classAt(j))) j++;
      const parts = j < s.to ? s.classAt(j).split("|") : [];
      if (!parts.includes("VB") || STATES.has(lower(j)) || ALIKE.has(lower(j))) return false;
      return parts.length === 1 || after || /^(?:DET|POSS|OBJ|PRON|PREP|RB)$/.test(s.classAt(j + 1));
    };
    // "and merge the branch"; after "to" or a new clause the verb may be another's: "to stay there and wait"
    for (let j = right + 1; j < to && classAt(j) !== "TO" && classAt(j) !== "SUB" && !CLAUSE_WORDS.has(lower(j)); j++) {
      if ((JOINS.test(lower(j)) || lower(j) === "then") && does(here, j + 1, false)) return true;
    }
    // "you" and what you do, as a main clause: "You merge.", "then you merge", and not "as you call it"
    const around = [here];
    if (from > 1) around.push(sentence(tokens, from - 2));
    if (to + 1 < tokens.length) around.push(sentence(tokens, to + 1));
    return around.some((s) => {
      for (let j = s.from; j < s.to; j++) {
        if (j === left || lower(j) !== "you" || !does(s, j + 1, true)) continue;
        let before = j - 1;
        while (before >= s.from && SKIPPED.has(s.classAt(before))) before--;
        if (before < s.from || /^(?:,|"|CONJ)$/.test(s.classAt(before))) return plain(s);
      }
      return false;
    });
  }

  return { wordClass, features, helper, command, routine };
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
   * past and the present of one verb ("read"), which a helper verb, a command or a course of action settles
   * (`helper`, `command` and `routine` of the describer).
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
    const { s, g, total } = this.score(tokens, i, entry.alt);
    let second = (entry.weights ? total(entry as Layer, [...s, g]) : g) > 0;
    if (entry.tense) {
      // "to read", "will read", "did you read" are the present; "have read", "was read" the past.
      const tense = this.describe.helper(tokens, i);
      if (tense) second = tense === "present";
      // A command is the present too ("Finally, read its summary."), and so is what "you" do as a matter of
      // course ("You read its summary and merge."). The model takes both for a story's: "She sat down, read
      // the letter and wept.", "You read the letter."
      else if (this.describe.command(tokens, i) || this.describe.routine(tokens, i)) second = true;
    }
    if (DOES.has(key) && isButton(tokens, i)) second = true;
    const after = beside(tokens, i, 1);
    const next = lowerAt(tokens, after);
    const before = beside(tokens, i, -1);
    const prev = lowerAt(tokens, before);
    // Strong local evidence can outweigh the topic of the whole sentence, especially when both
    // senses occur together ("Lead paint can lead to poisoning").
    if (key === "lead") {
      if (/^(?:pipes?|paint|poisoning|solder|dust|exposure|contamination|toxicity|levels?|ore|smelting)$/.test(next)) second = false;
      if (/^(?:roles?|singers?|guitarists?|actors?|actresses|engineers?|developers?|designer|author|investigator|story|vocalist|times?)$/.test(next)
          || (next === "of" && /^(?:a|the|their|our|his|her)$/.test(prev))
          || (next === "to" && /^(?:can|could|will|would|may|might|must|should|to|often|also)$/.test(prev))) second = true;
    }
    if (key === "object" && /^(?:storage|stores?|oriented|models?|literals?|properties|keys|references?|types?)$/.test(next)) second = false;
    if (key === "read" && /^(?:a|the|one|each|per|every|first|last|next|second|this|that|another|database|disk|cache)$/.test(prev)
        && /^(?:fails?|failed|succeeds?|succeeded|returns?|returned|takes?|took|was|is|costs?|operations?|replicas?|requests?|permissions?|access|paths?|latency)$/.test(next)) second = true;
    // "Export, and you're done." A standalone command followed by its result.
    if (DOES.has(key) && (before < 0 || ENDS_SENTENCE.test(prev)) && next === "," && lowerAt(tokens, after + 1) === "and"
        && /^you(?:['’](?:re|ll|ve))?$/.test(lowerAt(tokens, after + 2))) second = true;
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
