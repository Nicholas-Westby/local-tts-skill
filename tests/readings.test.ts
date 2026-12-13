// What the dictionaries alone get wrong: names, full stops after short words, and words with two readings
// ("lives", "read", "lead"), which scripts/lib/heteronyms.ts chooses from the words around them.
// Needs the models: node local-tts/scripts/setup.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toBritish } from "../local-tts/scripts/lib/cmudict.ts";
import { createG2P, type G2P } from "../local-tts/scripts/lib/g2p.ts";
import { ASSETS, MODELS } from "../local-tts/scripts/lib/paths.ts";

const engines = new Map<boolean, Promise<G2P>>();
const engine = (british: boolean) => engines.get(british) ?? engines.set(british, createG2P({ british, dataDir: MODELS })).get(british)!;
const tokens = async (text: string, british = false) => (await engine(british))(text);
const said = async (text: string, british = false) => (await tokens(text, british)).map((t) => t.phonemes + t.whitespace).join("");
/** The phonemes given to `word` (its nth occurrence), inside a hyphenated compound too. */
const word = async (text: string, target: string, british = false) => {
  const found = (await tokens(text, british)).find((t) => t.text.toLowerCase().replace(/[.,;:!?]+$/, "") === target.toLowerCase());
  assert.ok(found, `"${target}" is not a word of "${text}"`);
  return found.phonemes!.replace(/[.,;:!?]+$/, "");
};

test("names the dictionary lacks or gets wrong", async () => {
  assert.match(await said("She moved to Los Angeles."), / lˈɔs ˈænʤəlɪs\.$/);
  assert.equal(await said("Los Angeles.", true), "lˈɒs ˈanʤɪlˌiːz.");
  assert.equal(await word("We drove to Des Moines.", "Moines"), "mˈYn");
  assert.equal(await word("Siobhan's talk went well.", "Siobhan's"), "ʃəvˈɔnz");
  // words that CMUdict has wrong: the table is asked first, for their plurals and possessives too
  for (const [text, target, want] of [
    ["Imogen's car is a Kia.", "Imogen's", "ˈɪməʤənz"],
    ["Imogen's car is a Kia.", "Kia", "kˈiə"],
    ["Marcie ordered the fajitas.", "Marcie", "mˈɑɹsi"],
    ["Marcie ordered the fajitas.", "fajitas", "fəhˈiTəz"],
    ["Mr. Mejia had a feeling of deja vu.", "Mejia", "məhˈiə"],
    ["Mr. Mejia had a feeling of deja vu.", "deja", "dˈAʒɑ"],
  ]) assert.equal(await word(text, target), want, text);
  // British place names whose spelling misleads; a British voice has its own Birmingham, and phrases of its own
  assert.equal(await word("We drove from Milngavie to Alnwick.", "Milngavie", true), "mɪlɡˈI");
  assert.equal(await word("We drove from Milngavie to Alnwick.", "Alnwick"), "ˈænɪk");
  assert.equal(await word("She moved to Birmingham.", "Birmingham", true), "bˈɜːmɪŋəm");
  assert.equal(await word("She moved to Birmingham.", "Birmingham"), "bˈɜɹmɪŋhˌæm");
  // an American dictionary entry is turned into British sounds: "-ham" and "-bury", the vowels of "hurry" and "watch", "new",
  // "-ora", and a spelling with an accent
  for (const [name, want] of [["Buckingham", "bˈʌkɪŋəm"], ["Banbury", "bˈanbəɹi"], ["Murray", "mˈʌɹi"], ["Watkins", "wˈɒtkɪnz"], ["Newman", "njˈuːmən"], ["Abraham", "ˈAbɹəham"], ["Whitechapel", "wˈItʧapᵊl"], ["Leonora", "lˌiːənˈɔːɹə"], ["Siobhán", "ʃəvˈɔːn"]])
    assert.equal(await word(`We met ${name} today.`, name, true), want, name);
  assert.equal(await word("We met Buckingham today.", "Buckingham"), "bˈʌkɪŋhˌæm");
  // given names that no dictionary has: the guess had "JAD-en" and "ROY-sin", and read "Mya" and "Khloe" as letters
  for (const [name, want] of [["Jaden", "ʤˈAdᵊn"], ["Kaitlin", "kˈAtlɪn"], ["Mya", "mˈIə"], ["Khloe", "klˈOi"], ["Roisin", "ɹOʃˈin"], ["Tadhg", "tˈIɡ"]])
    assert.equal(await word(`We met ${name} today.`, name), want, name);
  assert.equal(await word("We met Roisin today.", "Roisin", true), "ɹQʃˈiːn");
  assert.match(await said("A walk down Pall Mall.", true), / pˈal mˈal\.$/);
  assert.match(await said("We ate foie gras.", true), / fwˈɑː ɡɹˈɑː\.$/);
  // a spelling in capitals has its own entry; the ordinary word keeps its own
  assert.equal(await word("GNOME is a desktop.", "GNOME"), "ɡənˈOm");
  assert.equal(await word("A garden gnome.", "gnome"), "nˈOm");
});

test("plurals and possessives follow their word, names keep the name dictionary's reading", async () => {
  for (const [text, target, want] of [
    // CMUdict has slips of its own in ordinary plurals: these come from the main dictionary's word and the ending
    ["The venues were full.", "venues", "vˈɛnjˌuz"],
    ["She reiterates the point.", "reiterates", "ɹiˈɪTəɹˌAts"],
    ["The characters' names are long.", "characters'", "kˈɛɹəktəɹz"],
    // with a capital it may be a name that only looks like a plural
    ["Then Wes called Torres.", "Wes", "wˈɛs"],
    ["Then Wes called Torres.", "Torres", "tˈɔɹˌɛz"],
    // a short word is not a plural either
    ["A hi-res photo.", "hi-res", "hIɹˈɛz"],
    // a possessive is its owner and the ending: a name the table corrects, an acronym, a name said as a word
    ["Beth's sister is Beth.", "Beth's", "bˈɛθs"],
    ["Beth's sister is Beth.", "Beth", "bˈɛθ"],
    ["The NGO's office.", "NGO's", "ˌɛnʤˌiˈOz"],
    ["We like IKEA's shelves.", "IKEA's", "ˌIkˈiəz"],
    // particles and borrowed phrases
    ["They watched the Tour de France.", "de", "də"],
    ["We ate foie gras.", "Foie", "fwˈɑ"],
    ["We ate foie gras.", "gras", "ɡɹˈɑ"],
    ["A feeling of déjà vu.", "déjà", "dˈAʒɑ"],
  ]) assert.equal(await word(text, target), want, text);
});

test("nobody and anybody are one word, not no body and any body", async () => {
  // the American dictionary stresses their "bod", which the voices say as long as the word "body"
  for (const [text, target, want] of [
    ["It runs with nobody watching.", "nobody", "nˈObədi"],
    ["Nobody saw it.", "Nobody", "nˈObədi"],
    ["That is nobody's business.", "nobody's", "nˈObədiz"],
    ["Has anybody seen the report?", "anybody", "ˈɛnibədi"],
    ["It is anybody's guess.", "anybody's", "ˈɛnibədiz"],
    // as the dictionary has them: the other two already, and "body" where it is a word or a part with its own stress
    ["Somebody told everybody.", "Somebody", "sˈʌmbədi"],
    ["Somebody told everybody.", "everybody", "ˈɛvɹibədi"],
    ["An antibody test.", "antibody", "ˈæntəbˌɑdi"],
  ]) assert.equal(await word(text, target), want, text);
  assert.match(await said("There was no body of work to show."), / nˈO bˈɑdi /);
  // British voices: "nobody" as their dictionary has it, "anybody" like its "everybody", a full vowel without a stress
  assert.equal(await word("It runs with nobody watching.", "nobody", true), "nˈQbədi");
  assert.equal(await word("Has anybody seen the report?", "anybody", true), "ˈɛnɪbɒdi");
  assert.equal(await word("Somebody told everybody.", "everybody", true), "ˈɛvɹɪbɒdi");
});

test("a British voice keeps the and of a number", async () => {
  assert.equal(await word("She has worked here since 2009.", "2009", true), "tˈuː θˈWzᵊnd and nˈIn");
  assert.equal(await word("She has worked here since 2009.", "2009"), "tˈu θˈWzᵊnd nˈIn");
  assert.equal(await word("It has 105 rooms.", "105", true), "wˈʌn hˈʌndɹəd and fˈIv");
  assert.equal(await word("It was built in 1905.", "1905", true), "nˌIntˈiːn ˈQ fˈIv");
});

test("the plural of house is said with a z, the possessive is not", async () => {
  for (const [text, target, want] of [
    ["Safe houses were stations.", "houses", "hˈWzᵻz"],
    ["The museum houses old maps.", "houses", "hˈWzᵻz"],
    ["Fog hid the lighthouses.", "lighthouses", "lˈIthˌWzᵻz"],
    ["The house's roof leaks.", "house's", "hˈWsᵻz"],
    ["Babies put things in their mouths.", "mouths", "mˈWðz"],
  ]) assert.equal(await word(text, target), want, text);
  assert.equal(await word("Safe houses were stations.", "houses", true), "hˈWzɪz");
  // one reading now, so nothing to report
  assert.equal((await tokens("Safe houses were stations."))[1].chosen, undefined);
});

test("a full stop after a short word ends the sentence; after an initial or a title it does not", async () => {
  for (const text of ["Yes. It works.", "No. I won't go.", "We chose plan B. Then it rained.", "Watch it in 4K. It looks sharp."]) {
    const stops = (await tokens(text)).filter((t) => t.text === "." || t.text.endsWith(".")).length;
    assert.equal(stops, 2, `${text}: ${await said(text)}`);
    assert.equal(((await said(text)).match(/\./g) ?? []).length, 2, text);
  }
  assert.equal(((await said("J. K. Rowling wrote it.")).match(/\./g) ?? []).length, 1);
  assert.equal(((await said("Platform No. 9 is closed.")).match(/\./g) ?? []).length, 1);
});

test("a sentence can end with an abbreviation: the words after it decide", async () => {
  // the script with "|" where a sentence must end inside it; every other full stop belongs to its word
  for (const marked of [
    "We open at 9 a.m.| The first show starts at ten.",
    "Doors open at 7 p.m.| Admission is free.",
    "Kick-off is at 3 p.m.| Tickets are sold out.",
    "Doors open at 9 a.m. Monday to Friday.",
    "The call is at 9 a.m. Eastern time.| Join early.",
    "It starts at 9 a.m. Tokyo time.",
    "The 9 a.m. News is on.",
    "At 6 a.m. I get up.| At about 6 a.m. Maria gets up.",
    "We open at 9 a.m.| I will be there.",
    "The museum opens at 9 a.m.| Tours leave until 4 p.m. Saturday and Sunday.",
    "Doors at 7 p.m.| Show at 8 p.m.| Tickets at the door.",
    "He moved to the U.S.| It was 1998.",
    "The U.S. Army arrived.| The U.S. Open began.",
    "The firm is Acme Inc.| It makes anvils.",
    "They live in Washington, D.C.| The city is busy.",
    "She met Dr. Lee and Mr. Hart at St. Mary's.| They talked.",
    "It ends on Mon. Dec. 2.| Then we rest.",
    "He was born on Jan. 5, 1990.| He grew up in Ohio.",
    "We call that order n.| Same problem, new cost.",
    "The case was Roe v. Wade.",
    "Bring fruit, e.g. The Beatles liked apples.",
    "George W. Bush read it.| J. K. Rowling wrote it.",
  ]) {
    const text = marked.replaceAll("|", "");
    // sentence marks in the phonemes, by the number of the word they follow
    const found: number[] = [];
    let words = 0;
    for (const t of await tokens(text)) {
      if (/[.!?]$/.test(t.phonemes ?? "")) found.push(words + 1);
      if (t.whitespace) words++;
    }
    const want = marked.split(" ").flatMap((w, i) => (w.endsWith("|") ? [i + 1] : [])).concat(text.split(" ").length);
    assert.deepEqual(found, want, `${marked}: ${await said(text)}`);
  }
});

test("acronyms stay letters, a capital A can be the letter, an amount after an article keeps its unit singular", async () => {
  assert.equal(await word("We host on AWS over HTTPS.", "AWS"), "ˌAdˌʌbᵊljuˈɛs");
  assert.equal(await word("We host on AWS over HTTPS.", "HTTPS"), "ˌAʧtˌitˌipˌiˈɛs");
  assert.equal(await word("The LEDs are bright.", "LEDs"), "ˌɛlˌidˈiz");
  assert.equal(await word("Three NGOs signed.", "NGOs"), "ˌɛnʤˌiˈOz");
  assert.equal(await word("FREE SHIPPING ON ALL ORDERS", "ORDERS"), "ˈɔɹdəɹz");
  assert.equal(await word("Buy it at IKEA today.", "IKEA"), "ˌIkˈiə");
  assert.equal(await word("Option A is cheaper.", "A"), "ˈA");
  assert.equal(await word("We read it from A to Z.", "A"), "ˈA");
  assert.equal(await word("THIS IS A TEST.", "A"), "ɐ");
  assert.equal(await word("She read A Tale of Two Cities.", "A"), "ɐ");
  assert.match(await said("It's a $5 fee."), /fˈIv dˈɑləɹ fˈi/);
  assert.match(await said("It's a $3 million deal."), /mˈɪljᵊn dˈɑləɹ dˈil/);
  assert.match(await said("It costs $5 a month."), /fˈIv dˈɑləɹz/);
  assert.match(await said("He gave me a $20."), /twˈɛnti dˈɑləɹz/);
});

test("acronyms and technical terms that are said as words are said that way, however they are written", async () => {
  // "JAY-sahn": the full second vowel is what tells it from the name Jason
  for (const text of ["The API returns JSON.", "The API returns json.", "The API returns Json."])
    assert.equal(await word(text, "json"), "ʤˈAsˌɑn", text);
  assert.equal(await word("We met Jason today.", "Jason"), "ʤˈAsᵊn");
  for (const [text, target, want] of [
    ["Read the README first.", "README", "ɹˈidmˌi"],
    ["Read the Readme first.", "Readme", "ɹˈidmˌi"],
    ["The config is YAML or TOML.", "YAML", "jˈæmᵊl"],
    ["The config is YAML or TOML.", "TOML", "tˈɑmᵊl"],
    ["It runs on CUDA through WASM.", "CUDA", "kˈudə"],
    ["It runs on CUDA through WASM.", "WASM", "wˈɑzəm"],
    // part letters, part word
    ["Put NGINX in front of it.", "NGINX", "ˈɛnʤənˌɛks"],
    ["Sign in through LDAP.", "LDAP", "ˈɛldˌæp"],
    ["It runs on macOS and watchOS today.", "macOS", "mˌækˌOˈɛs"],
    ["It runs on macOS and watchOS today.", "watchOS", "wˌɑʧˌOˈɛs"],
    ["Run mkdir first.", "mkdir", "ˌɛmkˌAdˈɪɹ"],
    // words run together: the guess had "dat-i-time" and "sty-li-sheet"
    ["Parse the datetime.", "datetime", "dˈAttˌIm"],
    ["Edit the stylesheet.", "stylesheet", "stˈIlʃˌit"],
    ["See the CHANGELOG for more.", "CHANGELOG", "ʧˈAnʤlˌɔɡ"],
    // their plurals and possessives, and the parts of longer words
    ["Both READMEs are short.", "READMEs", "ɹˈidmˌiz"],
    ["The README's title is short.", "README's", "ɹˈidmˌiz"],
    ["JSON's rules are strict.", "JSON's", "ʤˈAsˌɑnz"],
    ["Three enums and two configs.", "enums", "ˈinˌʌmz"],
    ["It reads GeoJSON as well.", "GeoJSON", "ʤˌiOʤˈAsˌɑn"],
    ["Call JSON.stringify on it.", "JSON.stringify", "ʤˌAsɑnstɹˈɪŋᵻfˌI"],
    // letters, where the dictionaries have a word: "https" is not "http" and an s
    ["Use https everywhere.", "https", "ˌAʧtˌitˌipˌiˈɛs"],
  ]) assert.equal(await word(text, target), want, text);
  // "ES6" is not "ease six", "AES" not "eyes"
  assert.match(await said("It needs ES6 and AES-256."), /ˌiˈɛs sˈɪks ænd ˌAˌiˈɛs tˈu fˈɪfti sˈɪks/);
  // a file name is read from the same table: "dot JSON", not the name
  assert.equal(await said("Open package.json and README.md."), "ˈOpᵊn pˈækɪʤ dˈɑt ʤˈAsˌɑn ænd ɹˈidmˌi dˈɑt ˌɛmdˈi.");
  assert.match(await said("It reads config.yml."), /dˈɑt jˈæmᵊl\.$/);
  // a key of the table with a capital letter matches that spelling only: NAS is storage, Nas a name
  assert.equal(await word("Back it up to the NAS.", "NAS"), "nˈæs");
  assert.notEqual(await word("We met Nas today.", "Nas"), "nˈæs");
  // a British voice: the American entry in British sounds, or an entry of its own
  for (const [text, target, want] of [
    ["The API returns JSON.", "JSON", "ʤˈAsˌɒn"],
    ["Read the README first.", "README", "ɹˈiːdmiː"],
    ["Put NGINX in front of it.", "NGINX", "ˈɛnʤɪnɛks"],
    ["Sign in with OAuth today.", "OAuth", "ˈQɔːθ"],
    ["It runs on Kubernetes now.", "Kubernetes", "kˌuːbənˈɛtiːz"],
  ]) assert.equal(await word(text, target, true), want, text);
});

test("a word in capitals that no dictionary has is spelled only if it is short or cannot be said", async () => {
  const token = async (text: string, target: string) => (await tokens(text)).find((t) => t.text === target)!;
  // five letters or more that can be said as written: the guesser says them, and they are listed as guesses
  for (const [target, want] of [["NOVALUME", "nˈOvᵊljˌum"], ["ZYPHRA", "zˈIfɹə"], ["PYTHONPATH", "pˈIθənpˌæθ"]]) {
    const t = await token(`Set ${target} first.`, target);
    assert.deepEqual([t.phonemes, t.rating, t.spelled], [want, 1, undefined], target);
  }
  // with an ending, which the guesser would drop after capitals
  assert.equal(await word("NOVALUME's API is open.", "NOVALUME's"), "nˈOvᵊljˌumz");
  assert.equal(await word("Two NOVALUMEs arrived.", "NOVALUMEs"), "nˈOvᵊljˌumz");
  // short, or impossible to say: letters. Marked where that is in doubt: a long word, or four letters that make a syllable
  for (const [target, want, doubtful] of [
    ["XHTML", "ˌɛksˌAʧtˌiˌɛmˈɛl", true], ["RDBMS", "ˌɑɹdˌibˌiˌɛmˈɛs", true], ["ACLU", "ˌAsˌiˌɛljˈu", true],
    ["SMTP", "ˌɛsˌɛmtˌipˈi", false], ["AWS", "ˌAdˌʌbᵊljuˈɛs", false],
  ] as const) {
    const t = await token(`Use ${target} here.`, target);
    assert.deepEqual([t.phonemes, t.rating, t.spelled ?? false], [want, 3, doubtful], target);
  }
  // "US" and three letters is an agency, though it could be said: letters, and marked
  for (const target of ["USPTO", "USCIS", "USAAF"]) {
    const t = await token(`Ask the ${target} first.`, target);
    assert.deepEqual([t.rating, t.spelled], [3, true], target);
    assert.match(t.phonemes, /^jˌuˌɛs/, target);
  }
  // what a dictionary or the terms table has is not in doubt, as letters (HTTP, HTTPS) or as a word (NASA, JSON)
  for (const target of ["HTTP", "HTTPS", "NASA", "JSON"]) assert.equal((await token(`Use ${target} here.`, target)).spelled, undefined, target);
  // the way to have a guessed word spelled: its letters apart. Three capital letters or more in a row are letters,
  // an A among them is not the article and an I not the pronoun
  assert.equal(await said("As [AFAIK](=A F A I K) it works."), "ˌæz ˈA ˈɛf ˈA ˈI kˈA ɪt wˈɜɹks.");
  assert.match(await said("Made in the U S A today."), / jˈu ˈɛs ˈA tədˈA\.$/);
  assert.match(await said("Vitamin A I take daily."), / ɐ ˌI tˈAk /);
  // the port alone spells every such word, as misaki does
  const port = await createG2P({ dataDir: MODELS, faithful: true });
  assert.equal((await port("Set NOVALUME first."))[1].phonemes, "ˌɛnˌOvˌiˌAˌɛljˌuˌɛmˈi");
});

test("the terms table keeps its contract", async () => {
  const terms: { us: Record<string, string>; gb: Record<string, string> } = JSON.parse(readFileSync(join(ASSETS, "terms.json"), "utf8"));
  const names: { us: Record<string, string> } = JSON.parse(readFileSync(join(ASSETS, "names.json"), "utf8"));
  assert.ok(Object.keys(terms.us).length >= 120);
  for (const key of Object.keys(terms.us)) {
    // small letters for any capitals, or all capitals for that spelling alone; one table has a word, not both
    assert.match(key, /^(?:[a-z0-9]+|[A-Z]+)$/, key);
    assert.ok(!(key in names.us) && !(key.toLowerCase() in names.us), `${key} is in names.json too`);
  }
  for (const key of Object.keys(terms.gb)) assert.ok(key in terms.us, `${key} has a British form only`);
  for (const british of [false, true]) {
    // every sound is one the accent's own dictionary uses, and each word has its one main stress
    const gold: Record<string, string | Record<string, string | null>> = JSON.parse(readFileSync(join(MODELS, `${british ? "gb" : "us"}_gold.json`), "utf8"));
    const alphabet = new Set(Object.values(gold).flatMap((e) => (typeof e === "string" ? [...e] : Object.values(e).flatMap((ps) => [...(ps ?? "")]))));
    for (const [key, us] of Object.entries(terms.us)) {
      const ps = british ? (terms.gb[key] ?? toBritish(us, key)) : us;
      assert.deepEqual([...ps].filter((c) => c !== " " && !alphabet.has(c)), [], `${key} /${ps}/`);
      for (const part of ps.split(" ")) assert.equal(part.split("ˈ").length, 2, `${key} /${ps}/`);
      // and it is what the engine says for the word
      assert.equal((await tokens(`Use ${key} here.`, british))[1].phonemes, ps.replaceAll("ɾ", "T"), key);
    }
  }
});

// Each pair is one spelling in two sentences that leave no doubt.
const PAIRS: [string, string, string, string, string][] = [
  ["lives", "Thomas's brother lives in Leeds.", "lˈɪvz", "The firefighters saved nine lives.", "lˈIvz"],
  ["read", "I will read the manual tomorrow.", "ɹˈid", "She had read the manual twice.", "ɹˈɛd"],
  ["read", "You have to read this article.", "ɹˈid", "Have you read this article?", "ɹˈɛd"],
  ["lead", "They lead the league by six points.", "lˈid", "The old pipes were made of lead.", "lˈɛd"],
  ["close", "Close the lid before you shake the bottle.", "klˈOz", "The two towns are very close.", "klˈOs"],
  ["record", "Record your screen with one click.", "ɹəkˈɔɹd", "She broke the world record.", "ɹˈɛkəɹd"],
  ["use", "Use painter's tape along the trim.", "jˈuz", "There is no use in waiting.", "jˈus"],
  ["produce", "Bees produce honey.", "pɹədˈus", "Local produce tastes better.", "pɹˈOdˌus"],
  ["wind", "Wind the clock every morning.", "wˈInd", "A cold wind blew all night.", "wˈɪnd"],
  ["minute", "Wait one minute before stirring.", "mˈɪnət", "Even minute traces of peanut can cause a reaction.", "mInˈut"],
  ["present", "Present your ticket at the door.", "pɹizˈɛnt", "She opened the present at once.", "pɹˈɛzᵊnt"],
  ["separate", "Separate the eggs.", "sˈɛpəɹˌAt", "Keep the eggs separate.", "sˈɛpəɹət"],
  ["bass", "He plays bass in a jazz band.", "bˈAs", "The angler caught a bass in the lake.", "bˈæs"],
  ["tear", "A tear rolled down her cheek.", "tˈɪɹ", "Tear the paper along the fold.", "tˈɛɹ"],
  ["live", "The show airs live every Sunday.", "lˈIv", "Most of the presenters live in the next town.", "lˈɪv"],
  ["exports", "The tool exports each chart as an image.", "ɪkspˈɔɹts", "Coffee exports doubled last year.", "ˈɛkspˌɔɹts"],
  // words the chooser has no model for: the dictionary's reading for one part of speech, or its usual one
  ["records", "He records the show every week.", "ɹəkˈɔɹdz", "Never send customer records by email.", "ɹˈɛkəɹdz"],
];

test("a word with two readings follows its sentence", async () => {
  const wrong: string[] = [];
  for (const [target, first, a, second, b] of PAIRS) {
    for (const [text, want] of [[first, a], [second, b]]) {
      const got = await word(text, target);
      if (got !== want) wrong.push(`${text} -> ${target} /${got}/, wanted /${want}/`);
    }
  }
  assert.deepEqual(wrong, []);
  // the other forms of such a verb follow the verb
  assert.equal(await word("We exported the file twice.", "exported"), "ɛkspˈɔɹTᵻd");
  assert.equal(await word("Exporting takes a minute.", "Exporting"), "ɛkspˈɔɹTɪŋ");
  assert.equal(await word("They recorded the call.", "recorded"), "ɹəkˈɔɹdᵻd");
  // the usual reading where the other would need a clear sign
  assert.equal(await word("The deadline crept closer.", "closer"), "klˈOsəɹ");
  assert.equal(await word("Go inside and wait.", "inside"), "ɪnsˈId");
  // British voices get British sounds for the same choice
  assert.equal(await word("Thomas's brother lives in Leeds.", "lives", true), "lˈɪvz");
  assert.equal(await word("Record your screen with one click.", "record", true), "ɹɪkˈɔːd");
});

test("a button is named for what it does, and wind that gusts is the weather", async () => {
  for (const [text, target, want] of [
    ["Hit Record and start talking.", "Record", "ɹəkˈɔɹd"],
    ["Click Export to save the file.", "Export", "ɪkspˈɔɹt"],
    ["Tap Close to finish.", "Close", "klˈOz"],
    ["Click on \"Insert\" in the toolbar.", "Insert", "ɪnsˈɜɹt"],
    ["Press the Record button twice.", "Record", "ɹəkˈɔɹd"],
    ["Click Compress, then wait.", "Compress", "kəmpɹˈɛs"],
    ["Click Refresh to load the list again.", "Refresh", "ɹəfɹˈɛʃ"],
    ["Then hit Restart.", "Restart", "ɹistˈɑɹt"],
    ["The screen has a 120 hertz refresh rate.", "refresh", "ɹəfɹˈɛʃ"],
    ["The match turned just after the restart.", "restart", "ɹˈistˌɑɹt"],
    ["Click Refunds in the menu.", "Refunds", "ɹˈifˌʌndz"],
    // a name that is not pressed keeps what the sentence says
    ["She broke the Record again.", "Record", "ɹˈɛkəɹd"],
    ["Open the Project tab.", "Project", "pɹˈɑʤˌɛkt"],
    ["Expect rain and winds gusting up to forty miles an hour.", "winds", "wˈɪndz"],
    ["The path climbs and winds between the boulders.", "winds", "wˈIndz"],
    ["The log was mostly weather. Wind from the north-east, rising.", "Wind", "wˈɪnd"],
    ["Wind from the top of the spool.", "Wind", "wˈInd"],
  ]) assert.equal(await word(text, target), want, text);
});

test("read is the present in a command and after a helper verb, the past in a story", async () => {
  for (const [text, want] of [
    // a command: after a comma, after "and", in a quotation, after "please"
    ["Finally, read its summary.", "ɹˈid"],
    ["Once the agent has finished, read its summary.", "ɹˈid"],
    ["An hour later, read the report it wrote.", "ɹˈid"],
    ["When the run is done, open the pull request and read the diff.", "ɹˈid"],
    ["\"Read it,\" she said.", "ɹˈid"],
    ["She said, \"Read it.\"", "ɹˈid"],
    ["Please read on.", "ɹˈid"],
    // a story: something before the word is in the past, or commas set words off after a subject
    ["She sat down, read the letter and wept.", "ɹˈɛd"],
    ["He opened the file, read its summary and closed it.", "ɹˈɛd"],
    ["Pickwick, the president, read the paper.", "ɹˈɛd"],
    ["Dorian took the note up and read it.", "ɹˈɛd"],
    ["I have received your letter and read it twice.", "ɹˈɛd"],
    ["The poem, read aloud, moved them.", "ɹˈɛd"],
    // a question puts the helper verb before the subject; an adverb may stand between
    ["Have you ever read the Old Testament?", "ɹˈɛd"],
    ["Has anyone here read the whole thing?", "ɹˈɛd"],
    ["How many books did you read last year?", "ɹˈid"],
    ["Did anyone actually read the report?", "ɹˈid"],
    ["She has not yet read the report.", "ɹˈɛd"],
    // after "do" and "is" it is what is done; "is read" alone is the past
    ["All you do is read its summary.", "ɹˈid"],
    ["All I did was read the summary.", "ɹˈid"],
    ["It is read by millions.", "ɹˈɛd"],
    ["Everything they do is read as weakness.", "ɹˈɛd"],
    // someone is made to read; "have you read" asks, and "it" is as often what is read
    ["The teacher had us read that book.", "ɹˈid"],
    ["I'll have you read it to the class.", "ɹˈid"],
    ["Did she have you read it?", "ɹˈid"],
    ["What have you read so far?", "ɹˈɛd"],
    ["Who have you read lately?", "ɹˈɛd"],
    ["I had it read to me.", "ɹˈɛd"],
    ["We had them read by an expert.", "ɹˈɛd"],
  ]) assert.equal(await word(text, "read"), want, text);
});

test("you read is the present where the script tells what you do", async () => {
  for (const [text, want] of [
    // another thing that you do, in the present: joined to the word, or a clause of its own beside it
    ["You read its summary and merge the CI-green branch.", "ɹˈid"],
    ["An hour later you read its summary and merge the CI-green branch.", "ɹˈid"],
    ["The agent opens a pull request. You read its summary. You merge the branch.", "ɹˈid"],
    ["You give the agent a task. You read its summary.", "ɹˈid"],
    // how often
    ["Every morning you read its summary.", "ɹˈid"],
    ["Once a day, you read its summary.", "ɹˈid"],
    // a story, a state of mind and a question show no such thing
    ["You read its summary and merged the branch.", "ɹˈɛd"],
    ["You read my diary. You went through my things.", "ɹˈɛd"],
    ["You read the letter. You know what it says.", "ɹˈɛd"],
    ["You read my letter. You come here and tell me this?", "ɹˈɛd"],
  ]) assert.equal(await word(text, "read"), want, text);
});

test("the parts of a hyphenated compound are chosen too", async () => {
  assert.match(await word("It was a last-minute decision.", "last-minute"), /mˈɪnət$/);
  assert.match(await word("Take a five-minute break.", "five-minute"), /mˈɪnət$/);
  assert.match(await word("Use lead-free paint.", "lead-free"), /^lˈ?ɛd/);
  assert.match(await word("She is a well-read student.", "well-read"), /ɹˈɛd$/);
});

test("an acronym said as letters is a word of its own in a compound", async () => {
  for (const [text, target, want] of [
    // run into one word, "green" was said like an ending of "CI", and letters lost their stress: "see-pee-YOO-intensive"
    ["Push a CI-green branch.", "CI-green", "sˌiˈI ɡɹˈin"],
    ["An AI-powered tool.", "AI-powered", "ˈAˌI pˈWəɹd"],
    ["A CPU-intensive task.", "CPU-intensive", "sˌipˌijˈu ɪntˈɛnsɪv"],
    ["The US-based team.", "US-based", "jˌuˈɛs bˈAst"],
    ["An HTML-to-PDF step.", "HTML-to-PDF", "ˌAʧtˌiˌɛmˈɛl tə pˌidˌiˈɛf"],
    ["Send the X-API-Key header.", "X-API-Key", "ˈɛks ˌApˌiˈI kˈi"],
    ["The pre-CI checks.", "pre-CI", "pɹˈi sˌiˈI"],
    ["Set API_KEY first.", "API_KEY", "ˌApˌiˈI kˈi"],
    // capitals at the end of a name, a plural, small letters
    ["A macOS-native app.", "macOS-native", "mˌækˌOˈɛs nˈATɪv"],
    ["A PhD-level course.", "PhD-level", "pˈiˌAʧdˈi lˈɛvᵊl"],
    ["Five PRs-per-day pace.", "PRs-per-day", "pˌiˈɑɹz pɜɹ dˈA"],
    ["An api-first design.", "api-first", "ˌApˌiˈI fˈɜɹst"],
    // an acronym that is said as a word is a word like any other, and those stay one word
    ["A JSON-encoded body.", "JSON-encoded", "ʤˌAsɑnɪnkˈOdᵻd"],
    ["A NASA-funded study.", "NASA-funded", "nˌæsəfˈʌndᵻd"],
    ["A video-based course.", "video-based", "vˈɪdiObˌAst"],
    ["A well-known fact.", "well-known", "wˌɛlnˈOn"],
    // one letter and a word, a prefix the dictionary has, an ending
    ["A T-shirt.", "T-shirt", "tˈiʃˌɜɹt"],
    ["A non-US customer.", "non-US", "nˌɑnjˌuˈɛs"],
    ["He was DJ-ing all night.", "DJ-ing", "dˈiʤˌAˌɪŋ"],
  ]) assert.equal(await word(text, target), want, text);
  assert.equal(await word("Push a CI-green branch.", "CI-green", true), "sˌiːˈI ɡɹˈiːn");
  // the port alone runs them together, as misaki does
  const port = await createG2P({ dataDir: MODELS, faithful: true });
  assert.equal((await port("Push a CI-green branch."))[2].phonemes, "sˌiˈIɡɹˌin");
});

test("every choice is reported with the reading that was not chosen", async () => {
  const [, , lives] = await tokens("Thomas's brother lives in Leeds.");
  assert.deepEqual(lives.chosen, { is: "verb", other: "lˈIvz", otherIs: "noun" });
  const lead = (await tokens("The old pipes were made of lead.")).find((t) => t.text.startsWith("lead"))!;
  assert.equal(lead.chosen?.is, "the metal");
  assert.equal(lead.chosen?.other, "lˈid");
  // a word given in phonemes, or with one reading, reports nothing
  assert.equal((await tokens("They [lead](/lˈid/) the league."))[1].chosen, undefined);
  assert.equal((await tokens("The cat sat."))[1].chosen, undefined);
});

test("the chooser's data keeps its contract", () => {
  const model = JSON.parse(readFileSync(join(ASSETS, "heteronyms.json"), "utf8"));
  const phonemes = /^[^\s/[\]()]+$/;
  for (const [spelling, entry] of Object.entries<{ readings: { us: string; gb: string; is: string }[]; weights?: object; alt?: string }>(model.words)) {
    assert.equal(entry.readings.length, 2, spelling);
    for (const r of entry.readings) assert.ok(phonemes.test(r.us) && phonemes.test(r.gb) && r.is.length > 0, spelling);
    assert.notEqual(entry.readings[0].us, entry.readings[1].us, spelling);
    assert.notEqual(entry.readings[0].is, entry.readings[1].is, spelling);
    assert.ok(entry.alt === undefined || entry.alt === "N" || entry.alt === "J", spelling);
  }
  for (const [spelling, [question, add, alt]] of Object.entries<[string, number, string?]>(model.tail)) {
    assert.ok("VnNaA".includes(question) && Number.isFinite(add) && (alt === undefined || alt === "N" || alt === "J"), spelling);
  }
  const listed = Object.values<string>(model.lexicon).flatMap((words) => words.split(" "));
  assert.equal(new Set(listed).size, listed.length, "a word is listed under two classes");
  assert.ok(Object.keys(model.words).length >= 150 && listed.length > 20000);
});

test("product names, possessives and letter names survive normal prose", async () => {
  for (const [name, sounds] of [
    ["Airbnb", "ˌɛɹbˌiɛnbˈi"], ["GitHub's", "ɡˈɪthˌʌbz"], ["TypeScript", "tˈIpskɹˌɪpt"],
    ["LinkedIn", "lˌɪŋktˈɪn"], ["Cloudflare", "klˈWdflˌɛɹ"], ["NuGet", "nˈuɡˌɛt"],
    ["Databricks", "dˈATəbɹˌɪks"], ["SHA-256", "ʃˈɑ tˈu fˈɪfti sˈɪks"],
  ]) assert.equal(await word(`Check ${name} today.`, name), sounds, name);
  assert.equal(await word("Open VS Code.", "VS"), "vˈi ˈɛs");
  assert.match(await said("North vs. South"), /vˈɜɹsəs/);
  assert.equal(await word("Visit Airbnb.", "Airbnb", true), "ˌɛəbˌiːɛnbˈiː");
});

test("local evidence separates the two senses even in the same sentence", async () => {
  for (const [text, key, ...expected] of [
    ["Lead paint can lead to poisoning.", "lead", "lˈɛd", "lˈid"],
    ["She played a lead role.", "lead", "lˈid"],
    ["The lead developer found a lead pipe.", "lead", "lˈid", "lˈɛd"],
    ["They had a lead of six minutes.", "lead", "lˈid"],
    ["Export, and you're ready.", "export", "ɪkspˈɔɹt"],
    ["We object to using object storage.", "object", "əbʤˈɛkt", "ˈɑbʤəkt"],
    ["I read this every morning. Yesterday I read it twice.", "read", "ɹˈid", "ɹˈɛd"],
    ["We read the data every time. They read it last night.", "read", "ɹˈid", "ɹˈɛd"],
    ["The first read failed. The read replica was offline.", "read", "ɹˈid", "ɹˈid"],
  ]) {
    const matches = (await tokens(text)).filter((t) => t.text.toLowerCase() === key);
    assert.deepEqual(matches.map((t) => t.phonemes), expected, text);
    assert.ok(matches.every((t) => t.chosen?.other), text);
  }
});
