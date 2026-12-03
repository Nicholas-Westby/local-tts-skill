// CMUdict as a second dictionary: 135,000 American English words, many of them the names of people and
// places that the main dictionaries lack ("Los", "Angeles", "Margaret").
//
// CMUdict writes sounds in ARPABET ("L AO1 S"). `fromArpabet` turns that into the alphabet of the main
// dictionaries, following their habits: the stress mark stands before the vowel, an unstressed "er" is əɹ,
// a t between a stressed and an unstressed vowel is the flap ɾ, and "-le", "-en" after a consonant are ᵊl, ᵊn.
import { readFileSync } from "node:fs";

const VOWELS: Record<string, string> = {
  AA: "ɑ", AE: "æ", AH: "ʌ", AO: "ɔ", AW: "W", AY: "I", EH: "ɛ", ER: "ɜɹ", EY: "A", IH: "ɪ", IY: "i", OW: "O", OY: "Y", UH: "ʊ", UW: "u",
};
const CONSONANTS: Record<string, string> = {
  B: "b", CH: "ʧ", D: "d", DH: "ð", F: "f", G: "ɡ", HH: "h", JH: "ʤ", K: "k", L: "l", M: "m", N: "n", NG: "ŋ", P: "p", R: "ɹ", S: "s",
  SH: "ʃ", T: "t", TH: "θ", V: "v", W: "w", Y: "j", Z: "z", ZH: "ʒ",
};
const STRESS = ["", "ˈ", "ˌ"];

/** "L AO1 S" -> "lˈɔs" */
export function fromArpabet(arpabet: string): string | null {
  const phones = arpabet.trim().split(/\s+/).map((p) => ({ base: p.replace(/\d$/, ""), stress: /\d$/.test(p) ? Number(p.slice(-1)) : -1 }));
  let out = "";
  for (const [i, { base, stress }] of phones.entries()) {
    const previous = phones[i - 1];
    const next = phones[i + 1];
    if (stress >= 0) {
      if (!(base in VOWELS)) return null;
      if (stress === 0 && base === "AH") out += next && (next.base === "L" || next.base === "N") && previous && previous.stress < 0 && !phones[i + 2]?.base.match(/^[AEIOU]/) && syllabicAfter(previous.base, next.base) ? "ᵊ" : "ə";
      else if (stress === 0 && base === "ER") out += "əɹ";
      else out += STRESS[stress] + VOWELS[base];
    } else {
      if (!(base in CONSONANTS)) return null;
      // the American flap: "city", "water", "party"
      const flap = base === "T" && previous && (previous.stress >= 0 || previous.base === "R") && next && next.stress === 0 && !(next.base === "AH" && phones[i + 2]?.base === "N");
      out += flap ? "ɾ" : CONSONANTS[base];
    }
  }
  return out;
}

// "-le" and "-en" after these consonants are written with the reduced vowel ᵊ in the main dictionaries.
function syllabicAfter(consonant: string, liquid: string): boolean {
  return liquid === "L" ? !["L", "R", "W", "Y"].includes(consonant) : ["T", "D", "S", "Z", "SH", "ZH", "TH", "DH", "F", "V", "CH", "JH", "P", "B", "K", "G"].includes(consonant);
}

/** word (lower case) -> its pronunciations in ARPABET, from a cmudict.dict file. */
export function readCmudict(path: string): Map<string, string[]> {
  const words = new Map<string, string[]>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const comment = line.indexOf(" #");
    const space = line.indexOf(" ");
    if (space < 1) continue;
    const word = line.slice(0, space).replace(/\(\d+\)$/, "");
    const phones = (comment < 0 ? line : line.slice(0, comment)).slice(space + 1).trim();
    const known = words.get(word);
    if (known) known.push(phones);
    else words.set(word, [phones]);
  }
  return words;
}

/** CMUdict, read when the first word asks for it, answering in the alphabet of the voice's dialect. */
export class Names {
  private words: Map<string, string[]> | null = null;
  private path: string;
  private british: boolean;

  constructor(path: string, british: boolean) {
    this.path = path;
    this.british = british;
  }

  /** Every pronunciation of the word (lower case), the most common first; none if CMUdict lacks it. */
  find(word: string): string[] {
    this.words ??= readCmudict(this.path);
    return (this.words.get(word) ?? []).flatMap((phones) => {
      const ps = fromArpabet(phones);
      return ps === null ? [] : [this.british ? toBritish(ps, word) : ps];
    });
  }
}

const US_VOWELS = "AIOWYiuæɑəɛɪʊʌɔɜᵊᵻ";

/**
 * An American pronunciation in the British dictionaries' alphabet, by the regular correspondences between
 * the two (r is dropped unless a vowel follows, "o" as in "lot", the long vowels are marked). The spelling
 * settles what the sounds leave open: American ɑ and ɔ are British ɒ where the word is spelled with an o.
 */
export function toBritish(ps: string, spelling: string): string {
  spelling = spelling.normalize("NFD").replace(/\p{M}/gu, ""); // "Siobhán" is spelled with an a
  const sounds = [...ps];
  const isVowel = (c: string | undefined) => c !== undefined && US_VOWELS.includes(c);
  const vowelAt = sounds.flatMap((c, i) => (isVowel(c) ? [i] : []));
  const groups = spelling.toLowerCase().replace(/([^aeiouy])e$/, "$1").match(/[aeiouy]+/g) ?? [];
  const letters = (i: number) => (groups.length === vowelAt.length ? groups[vowelAt.indexOf(i)] : spelling.toLowerCase().includes("o") ? "o" : "a");
  const first = (i: number, start: RegExp) => i === vowelAt[0] && start.test(spelling);
  let out = "";
  for (let i = 0; i < sounds.length; i++) {
    const c = sounds[i];
    const stressed = sounds[i - 1] === "ˈ" || sounds[i - 1] === "ˌ";
    let next = i + 1;
    const r = sounds[next] === "ɹ";
    if (r) next++;
    while (sounds[next] === "ˈ" || sounds[next] === "ˌ") next++;
    const beforeVowel = isVowel(sounds[next]);
    if (!isVowel(c)) {
      out += c === "ɾ" ? "t" : c === "ʔ" ? "t" : c;
      continue;
    }
    if (r) {
      // vowel + r
      const linking = beforeVowel ? "ɹ" : "";
      if (c === "ɜ") out += (beforeVowel && /^o?u$/.test(letters(i)) ? "ʌ" : "ɜː") + linking; // "Murray" has the vowel of "hurry"
      else if (c === "ə") out += "ə" + linking;
      else if (c === "ɑ") out += (beforeVowel && letters(i).includes("o") ? "ɒ" : "ɑː") + linking;
      else if (c === "ɔ" || c === "O") out += (beforeVowel && !stressed ? "ɔː" : beforeVowel && /^o$/.test(letters(i)) && sounds[next] !== "i" && !(next === sounds.length - 1 && /ora$/i.test(spelling)) ? "ɒ" : "ɔː") + linking; // "Morris", but "Leonora"
      else if (c === "ɪ" || c === "i") out += beforeVowel ? "ɪəɹ" : "ɪə";
      else if (c === "ɛ") out += beforeVowel ? (letters(i).startsWith("a") ? "ɛːɹ" : "ɛɹ") : "ɛː";
      else if (c === "æ") out += "aɹ";
      else if (c === "ʊ" || c === "u") out += "ʊə" + linking;
      else out += c + (beforeVowel ? "ɹ" : "ə");
      i++;
      continue;
    }
    if (c === "æ") out += "a";
    else if (c === "ə" && /^[iy]$/.test(letters(i)) && next < sounds.length) out += "ɪ";
    else if (c === "O") out += "Q";
    else if (c === "ᵻ") out += "ɪ";
    else if (c === "ɑ") out += letters(i).includes("o") || (first(i, /^s?(?:w|qu)a[^h]/i) && sounds[i - 1] !== "ˌ") ? "ɒ" : "ɑː"; // "Watkins", "Swanson"
    else if (c === "ɔ") out += /^o$/.test(letters(i)) ? "ɒ" : "ɔː";
    else if (c === "i") out += stressed ? "iː" : next >= sounds.length ? "i" : "ɪ";
    else if (c === "u" && first(i, /^new/i) && stressed && sounds[i - 2] === "n") out = out.slice(0, -1) + "j" + out.slice(-1) + "uː"; // "Newman"
    else if (c === "u") out += stressed || next >= sounds.length ? "uː" : "ʊ";
    else out += c;
  }
  // the British dictionaries mark a secondary stress only before the main one
  const main = out.indexOf("ˈ");
  if (main >= 0) out = out.slice(0, main) + out.slice(main).replaceAll("ˌ", "");
  // place-name endings that an American says in full: "Buckingham", "Amersham", "Banbury"
  if (/[^aeiou]ham$/i.test(spelling) && spelling.length > 6 && !/raham$/i.test(spelling)) out = out.replace(/(?<![ˈˌ]h?)h?am$/, "əm");
  if (/.{2}bury$/i.test(spelling)) out = out.replace(/bɛɹi$/, "bəɹi");
  return out;
}
