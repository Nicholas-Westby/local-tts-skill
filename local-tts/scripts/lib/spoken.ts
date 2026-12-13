// Text that is not read as written: the words to say for it.
//
// The dictionary reads words. A time, a range, a unit or an abbreviation has to be turned into words first:
// "12:05" is "twelve oh five", "pages 3-7" is "pages three to seven", "5 km" is "five kilometres".
//
// Every rule looks at one whitespace-separated word (its core, without the sentence's quotes, brackets and
// trailing punctuation) and at its neighbours. A rule fires only when the form or its context settles what
// the text means; anything ambiguous is left to the dictionary, because a wrong reading of ordinary prose is
// worse than a known gap.

export interface Reading {
  /** text.slice(start, end) is the stretch that is read differently; it holds no whitespace. */
  start: number;
  end: number;
  /** The words to say for it: plain words the dictionary reads. */
  say: string;
}

interface Word { start: number; core: string; cs: number; post: string; linked: boolean }
const LINK = /\[([^\]]+)\]\(([^)]*)\)/g;

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function cardinal(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "");
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred` + (n % 100 ? " " + cardinal(n % 100) : "");
  return `${cardinal(Math.floor(n / 1000))} thousand` + (n % 1000 ? " " + cardinal(n % 1000) : "");
}

const ORDINAL: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
function ordinal(n: number): string {
  return cardinal(n).replace(/[a-z]+$/, (w) => ORDINAL[w] ?? (w.endsWith("y") ? w.slice(0, -1) + "ieth" : w + "th"));
}

const digits = (s: string) => [...s].map((d) => ONES[+d]).join(" ");
/** Two-digit minutes and seconds as a clock reads them: 05 is "oh five". */
const clock = (s: string) => (s === "00" ? "oh oh" : s[0] === "0" ? "oh " + ONES[+s[1]] : cardinal(+s));
/** A number as written, except that a decimal ending in zero keeps its zeros ("3.10" is not "3.1"). */
const num = (s: string) => {
  const m = /^([-−+]?[\d,]+)\.(\d*0)$/.exec(s);
  return m ? `${m[1]} point ${digits(m[2])}` : s.replace("−", "-");
};

const NUM = /^[-−+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const isCap = (s: string | undefined) => !!s && /^\p{Lu}/u.test(s);
const isLow = (s: string | undefined) => !!s && /^[\p{Ll}\d]/u.test(s);

const MONTHS = "January February March April May June July August September October November December".split(" ");
const MONTH_ABBR: Record<string, number> = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Sept: 9, Oct: 10, Nov: 11, Dec: 12 };
const DAY_ABBR: Record<string, string> = {
  Mon: "Monday", Tue: "Tuesday", Tues: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Thur: "Thursday",
  Thurs: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday",
};

// Units after a number. A starred word is the one that takes the plural ("kilometer* per hour").
const UNITS: Record<string, string> = {
  km: "kilometer", m: "meter", cm: "centimeter", mm: "millimeter", µm: "micrometer", μm: "micrometer",
  mi: "mile", ft: "foot", yd: "yard", in: "inch", kg: "kilogram", g: "gram", mg: "milligram", µg: "microgram",
  t: "tonne", lb: "pound", lbs: "pound", oz: "ounce", l: "liter", L: "liter", ml: "milliliter", mL: "milliliter",
  s: "second", sec: "second", secs: "second", ms: "millisecond", µs: "microsecond", μs: "microsecond",
  ns: "nanosecond", min: "minute", mins: "minute", h: "hour", hr: "hour", hrs: "hour",
  Hz: "hertz", kHz: "kilohertz", MHz: "megahertz", GHz: "gigahertz",
  W: "watt", kW: "kilowatt", MW: "megawatt", Wh: "watt hour", kWh: "kilowatt hour", mAh: "milliamp hour",
  V: "volt", mV: "millivolt", kV: "kilovolt",
  KB: "kilobyte", kB: "kilobyte", MB: "megabyte", GB: "gigabyte", TB: "terabyte", PB: "petabyte",
  kbps: "kilobit* per second", Mbps: "megabit* per second", Gbps: "gigabit* per second",
  px: "pixel", // mph, kph and fps are left as letters, which is how they are usually said
  "km/h": "kilometer* per hour", "m/s": "meter* per second", "°": "degree", "°C": "degree* Celsius", "°F": "degree* Fahrenheit",
};
const AREA = new Set(["ft", "m", "km", "mi", "in", "yd", "cm"]);
const LENGTH_ADJ = new Set(["long", "tall", "wide", "high", "deep", "thick", "away", "apart", "across", "below", "above"]);
const NETWORK = new Set(["network", "networks", "phone", "phones", "signal", "coverage", "speed", "speeds", "data", "connection", "service"]);

function unit(key: string, n: string): string {
  const name = UNITS[key];
  if (/^[-−+]?1$/.test(n)) return name.replace("*", "");
  const plural = (w: string) => (w === "foot" ? "feet" : w === "inch" ? "inches" : w.endsWith("hertz") ? w : w + "s");
  return name.includes("*") ? name.replace(/(\w+)\*/, (_, w) => plural(w)) : name.replace(/\w+$/, plural);
}

const CURRENCY: Record<string, [string, string]> = {
  $: ["dollar", "dollars"], "£": ["pound", "pounds"], "€": ["euro", "euros"], "¥": ["yen", "yen"], "₹": ["rupee", "rupees"],
};
const MAGNITUDE: Record<string, string> = {
  k: "thousand", K: "thousand", m: "million", M: "million", mn: "million", b: "billion", B: "billion", bn: "billion", tn: "trillion", T: "trillion",
};
const CURRENCY_WORDS = new Set(["dollars", "euros", "pounds", "yen", "rupees", "USD", "EUR", "GBP", "dollar", "euro", "pound"]);
const PER: Record<string, string> = {
  month: "month", mo: "month", year: "year", yr: "year", week: "week", wk: "week", day: "day", hour: "hour", hr: "hour",
  night: "night", person: "person", user: "user", seat: "seat", head: "head", kg: "kilogram", lb: "pound",
};

// The parts of dotted names that are not read as written; the last part must be one of these for a word
// to count as a file or domain name at all, so that "end.Then" typed without a space is left alone.
// An extension in capitals is said as the dictionary or assets/terms.json has it: "JSON" as a word, "CSV" as
// letters. Giving it a respelling here instead ("jason") says another word.
const DOMAINS: Record<string, string> = {
  com: "com", org: "org", net: "net", io: "IO", dev: "dev", ai: "AI", co: "co", uk: "UK", edu: "EDU", gov: "gov",
  app: "app", info: "info", tv: "TV",
};
const DOTTED: Record<string, string> = {
  ...DOMAINS, NET: "net",
  md: "MD", txt: "text", html: "HTML", htm: "HTM", css: "CSS", js: "JS", mjs: "MJS", ts: "TS", tsx: "TSX", jsx: "JSX",
  json: "JSON", jsonl: "JSONL", yaml: "YAML", yml: "YAML", toml: "TOML", py: "PY", rb: "RB", rs: "RS", cpp: "CPP", sh: "SH",
  sql: "SQL", csv: "CSV", pdf: "PDF", png: "PNG", jpg: "JPG", jpeg: "JPEG", gif: "GIF", svg: "SVG",
  mp3: "MP3", mp4: "MP4", wav: "WAV", zip: "zip", exe: "EXE", xml: "XML", log: "log", env: "env", lock: "lock",
  ini: "INI", docx: "DOCX", xlsx: "XLSX",
};
const PART: Record<string, string> = { www: "W W W", ...DOTTED };

// Roman numerals: after these words a numeral is a number; after a ruler's name it is "the Eighth".
const NUMBERED = new Set(("war chapter part phase type act scene book volume vol section article episode stage level " +
  "season round bowl apollo appendix title class schedule").split(" "));
const STRONG = new Set("war chapter part book volume act scene phase episode section article type".split(" "));
const RULERS = new Set(("Henry Edward George William Charles James Elizabeth Louis Richard Mary Anne John Paul Pius Leo " +
  "Benedict Gregory Innocent Clement Urban Boniface Alexander Peter Ivan Nicholas Frederick Philip Felipe Ferdinand " +
  "Napoleon Ramesses Ptolemy Otto Wilhelm Ludwig Gustav Christian Olaf Harald Haakon Alfonso Pedro Umberto Robert " +
  "David Malcolm Stephen Constantine Leopold Rudolf Francis Joseph Victor Juan Carlos").split(" "));
const ROMAN = /^(?=[MDCLXVI])M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;
function roman(s: string): number {
  const v: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  return [...s].reduce((n, c, i) => (v[c] < (v[s[i + 1]] ?? 0) ? n - v[c] : n + v[c]), 0);
}

// Words that open a sentence: after "Main St.", "plan B." or "the U.S." they say the full stop ended it. Only
// words that no name starts with: "the U.S. Open" and "U.S. No. 1" go on.
export const OPENERS = new Set(("The A An I We You He She They It This That These Those There Then But And So Or Our My Your " +
  "His Her Its Their In On At After Before When While If As For From To With Now Next Later Today Tonight Tomorrow " +
  "Yesterday Here What Why How Who Where Which Once Because Since Although Unless Until Finally However Meanwhile " +
  "Instead Still Also Each Every Some Most Many Both Please Let Turn Go Take Under Over By About Into During Without " +
  "Within Through Across Above Below Inside Outside").split(" "));

// Titles before a name ("Dr.", "Mr.", "Mrs.", "Ms." and "Sgt." are in the dictionary).
const TITLES: Record<string, string> = {
  Gen: "general", Gov: "governor", Sen: "senator", Rep: "representative", Rev: "reverend", Capt: "captain",
  Lt: "lieutenant", Col: "colonel", Cpl: "corporal", Pvt: "private", Maj: "major", Adm: "admiral", Cmdr: "commander",
  Supt: "superintendent", Det: "detective", Insp: "inspector", Hon: "honorable", Pres: "president", Fr: "father",
  Msgr: "monsignor", Atty: "attorney", Prof: "professor", Ft: "fort", Mt: "mount",
};
// Two-letter codes after a town: "Austin, TX." Some are also a degree after a person's name, a city or a word
// ("Ana Ruiz, MD", "Sure, OK"): those need the postal code after them. Others are words ("Sam, IN the box"),
// and need a town that is not the first word of the sentence.
const STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
  MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
  OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia",
  WI: "Wisconsin", WY: "Wyoming",
};
const STATE_NEEDS_CODE = new Set(["OK", "MD", "MA", "MS", "PA", "LA"]);
const STATE_WORDS = new Set(["OR", "IN", "ME", "HI", "OH", "AL", "ID", "DE", "CO"]);
const STREETS: Record<string, string> = {
  Ave: "avenue", Rd: "road", Ln: "lane", Ct: "court", Pl: "place", Sq: "square", Cir: "circle", Ter: "terrace", Trl: "trail",
};
const ROADS: Record<string, string> = { Blvd: "boulevard", Hwy: "highway", Pkwy: "parkway", Fwy: "freeway", Expy: "expressway", Rte: "route" };
const COMPASS: Record<string, string> = { N: "north", S: "south", E: "east", W: "west" };
const STREET_WORDS = new Set("St Ave Rd Blvd Dr Ln Ct Pl Hwy Pkwy Street Avenue Road Boulevard Drive Lane Court Place Way Highway Parkway".split(" "));
// Before "St." these make it a saint even after a house number: "at 5 Mount St. Helens Road".
const BEFORE_SAINT = new Set(["Mount", "Mt", "Fort", "Ft", "Port", "Lake", "Cape", "Isle"]);
const SPELLED_HOURS = new Set("one two three four five six seven eight nine ten eleven twelve thirty fifteen forty-five o'clock".split(" "));

const CHEMICALS: Record<string, string> = {
  H2O: "H two O", CO2: "C O two", H2O2: "H two O two", N2O: "N two O", NO2: "N O two", SO2: "S O two",
  CH4: "C H four", NH3: "N H three", H2SO4: "H two S O four", R2D2: "R two D two", C3PO: "C three P O",
};
// Terms with a digit that the dictionary would cut in the wrong place: "IPv4" is not "ip" and "v4", "2FA" not "two fa".
const CODES: Record<string, string> = {
  ipv4: "I P V four", ipv6: "I P V six", "2fa": "two F A", k8s: "K eight S", k3s: "K three S",
  a11y: "accessibility", i18n: "internationalization", l10n: "localization",
};
const OPERATORS: Record<string, string> = {
  "<": "is less than", ">": "is greater than", "<=": "is less than or equal to", ">=": "is greater than or equal to",
  "=": "equals", "==": "equals", "!=": "is not equal to", "+": "plus",
};
const ID_CUES = new Set(["code", "PIN", "pin", "ZIP", "zip", "postcode", "ID", "id", "serial", "extension", "ext"]);
const ID_NOUNS = new Set(["order", "account", "tracking", "reference", "confirmation", "invoice", "ticket", "case", "serial", "policy"]);
const DATE_NEXT = new Set("at in on and or to through until till from is was will would we I it they he she you when by for".split(" "));
// "on 1/2" is a date; "by 1/2" is a fraction.
const DATE_PREPS = new Set(["on", "On", "since", "until", "dated"]);

// A link is one word. It keeps its own reading, and its neighbours see the text it shows: in
// "[418](=four eighteen) Maple St." the street still has its house number.
function words(text: string): Word[] {
  return [...text.matchAll(/(?:\[[^\]]+\]\([^)]*\)|\S)+/g)].map((m) => {
    const shown = m[0].replace(LINK, "$1");
    const lead = /^[(["“‘]*/.exec(shown)![0].length;
    const body = shown.slice(lead);
    const core = body.replace(/[)\]"”’'.,;:!?…]+$/, "");
    return { start: m.index, core, cs: m.index + lead, post: body.slice(core.length), linked: shown !== m[0] };
  });
}

/** The stretches of `text` that are not read as written, in order and without overlap. */
export function readings(text: string, british: boolean): Reading[] {
  const ws = words(text);
  const out: Reading[] = [];
  const at = (i: number) => ws[i]?.core;
  const ends = (i: number) => i < 0 || /[.!?:]/.test(ws[i].post);
  // A name before this word: capitalised and not merely the first word of a sentence.
  const nameBefore = (i: number) => isCap(at(i - 1)) && !ends(i - 2) && !ws[i - 1].post;
  // A house number and the street's name before this word ("418 Maple", "12 Old Mill"), not a year ("In 1980 Mount").
  const housed = (i: number) => {
    let k = i - 1;
    while (k >= 0 && k > i - 4 && isCap(at(k)) && (!ws[k].post || (ws[k].post === "." && at(k)! in COMPASS))) k--;
    if (k < 0 || k === i - 1 || !/^\d+[A-Za-z]?$/.test(at(k)!) || ws[k].post || BEFORE_SAINT.has(at(i - 1)!)) return false;
    return !(/^(?:1\d|20)\d\d$/.test(at(k)!) && /^(?:in|by|since|until|during|of|from|after|before)$/i.test(at(k - 1) ?? ""));
  };
  // "40 N. Main St.", "1200 W. 5th Ave.": a compass point between a house number and a street
  const compass = (i: number) => at(i)! in COMPASS && /^\d+$/.test(at(i - 1) ?? "") && !ws[i - 1].post && [2, 3].some((k) => STREET_WORDS.has(at(i + k) ?? ""));
  const day = (s: string | undefined) => !!s && /^\d{1,2}$/.test(s) && +s >= 1 && +s <= 31;
  const unitName = (key: string, n: string) => (british ? unit(key, n).replace(/(met|lit)er/, "$1re") : unit(key, n)); // "kilometres"
  const month = (s: string | undefined) => !!s && (MONTHS.includes(s) || s in MONTH_ABBR);
  const dateWords = (m: number, d: number) =>
    british ? `the ${ordinal(d)} of ${MONTHS[m - 1]}` : `${MONTHS[m - 1]} ${ordinal(d)}`;

  // The span of a word, with its full stop when the stop belongs to the abbreviation: when more punctuation
  // follows it ("Mon.,") or the sentence clearly goes on. Before a capital or at the end of the text the stop is
  // left outside, so that it still ends the sentence.
  const span = (i: number, say: string, dot: "never" | "always" | "auto" = "never"): Reading => {
    const w = ws[i];
    const next = at(i + 1);
    if (w.linked) return { start: w.cs, end: w.cs, say }; // nothing: the link says how it is read
    const keep = w.post[0] === "." && (dot === "always" || (dot === "auto" && (w.post.length > 1 || isLow(next))));
    return { start: w.cs, end: w.cs + w.core.length + (keep ? 1 : 0), say };
  };

  const rules: ((w: Word, i: number) => Reading | Reading[] | null)[] = [
    // The second half of a British postcode, letter by letter: "SE1 7AT" is not "seven at". "PS5 1TB" is a size.
    (w, i) => {
      const m = /^(\d)([ABD-HJLNP-UW-Z])([ABD-HJLNP-UW-Z])$/.exec(w.core);
      if (!m || /^[GT]B$/.test(m[2] + m[3]) || !/^[A-Z]{1,2}\d[A-Z\d]?$/.test(at(i - 1) ?? "") || ws[i - 1].post) return null;
      return span(i, `${ONES[+m[1]]} ${m[2]}.${m[3]}`);
    },
    // Numeric dates: month/day/year for American voices, day/month/year for British ones unless the numbers decide.
    (w, i) => {
      let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(w.core);
      let [y, mo, d] = m ? [m[1], +m[2], +m[3]] : ["", 0, 0];
      if (!m) {
        m = /^(\d{1,2})([/.-])(\d{1,2})(?:\2(\d{4}))?$/.exec(w.core);
        if (!m || (!m[4] && !(m[2] === "/" && DATE_PREPS.has(at(i - 1) ?? "")))) return null;
        const [a, b] = [+m[1], +m[3]];
        [mo, d] = a > 12 || (british && b <= 12) ? [b, a] : [a, b];
        y = m[4] ?? "";
      }
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      return span(i, dateWords(mo, d) + (y ? (british ? " " : ", ") + y : ""));
    },
    // Clock times and ratios.
    (w, i) => {
      const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:([ap])\.?m)?$/i.exec(w.core);
      const cue = [at(i - 1), at(i - 2)].some((s) => /^(?:ratio|odds|aspect|scale)$/i.test(s ?? ""));
      if (m && +m[1] <= 24 && +m[2] < 60 && (!m[3] || +m[3] < 60) && !cue) {
        const h = +m[1];
        // "AM" after a spelled number is read as the verb; "a.m" is not.
        const ampm = m[4] ? ` ${m[4].toLowerCase()}.m` : "";
        const after = /^(?:[ap]m|[ap]\.m)$/i.test(at(i + 1) ?? "");
        const mins = m[2] !== "00" ? clock(m[2]) : ampm || after ? "" : h > 12 || h === 0 ? "hundred" : "o'clock";
        const secs = m[3] ? " " + clock(m[3]) : "";
        return span(i, `${cardinal(h)} ${mins}${secs}${ampm}`.replace(/ +/g, " ").trim(), m[4] ? "auto" : "never");
      }
      const port = /^localhost:(\d{2,5})$/.exec(w.core);
      // Ports are read in pairs: 8080 is "eighty eighty", but 3000 is "three thousand".
      if (port) return span(i, `localhost colon ${port[1].replace(/^(\d\d)(?!00)(\d\d)$/, "$1 $2")}`);
      const r = /^(\d{1,3}):(\d{1,3})$/.exec(w.core);
      if (r && !nameBefore(i)) return span(i, `${cardinal(+r[1])} to ${cardinal(+r[2])}`);
      const t = /^(\d{1,2})([ap])m$/i.exec(w.core);
      if (t && +t[1] >= 1 && +t[1] <= 12) return span(i, `${cardinal(+t[1])} ${t[2].toLowerCase()}.m`);
      // "five AM": after a number in words, "AM" is not the verb
      if (/^[AP]M$/.test(w.core) && SPELLED_HOURS.has((at(i - 1) ?? "").toLowerCase()) && !ws[i - 1].post) return span(i, `${w.core[0].toLowerCase()}.m`);
      return null;
    },
    // Money with a magnitude (2B, 3.4bn), yen and rupees, three decimals, and amounts per month.
    (w, i) => {
      const m = /^([$£€¥₹])(\d[\d,]*(?:\.\d+)?)(k|K|m|M|mn|b|B|bn|tn|T)?(?:\/(\w+))?$/.exec(w.core);
      if (m) {
        const [, sym, amount, mag, perKey] = m;
        const per = perKey ? PER[perKey] : "";
        if (perKey && !per) return null;
        // The dictionary reads plain $, £ and € amounts right; it lacks magnitudes, yen, rupees and 3 decimals.
        if (!mag && !/[¥₹]/.test(sym) && !/\.\d{3,}$/.test(amount)) return per ? span(i, `${sym}${amount} per ${per}`) : null;
        // "a $2B valuation": after the article the amount describes the next word, so the unit is singular
        const describes = /^an?$/i.test(at(i - 1) ?? "") && !ws[i - 1].post && !w.post && /^\p{L}/u.test(at(i + 1) ?? "");
        const name = CURRENCY[sym][(amount === "1" && !mag) || (describes && !per) ? 0 : 1];
        return span(i, `${amount} ${mag ? MAGNITUDE[mag] + " " : ""}${name}${per ? " per " + per : ""}`);
      }
      const n = /^(\d[\d,]*(?:\.\d+)?)(K|M|B|bn|mn)$/.exec(w.core);
      if (n && CURRENCY_WORDS.has(at(i + 1) ?? "")) return span(i, `${n[1]} ${MAGNITUDE[n[2]]}`);
      return null;
    },
    // Units: attached ("5km", "72°F", "6'2"") or after a number ("5 km"), and the "1h 30m" pair.
    (w, i) => {
      const fi = /^(\d)['’′](\d{1,2})["”″]?$/.exec(w.core);
      if (fi) {
        const r = span(i, `${cardinal(+fi[1])} foot ${cardinal(+fi[2])}`);
        return /^["”″]/.test(w.post) && !fi[0].match(/["”″]$/) ? { ...r, end: r.end + 1 } : r;
      }
      const m = /^([-−+]?\d[\d,]*(?:\.\d+)?)(\D.*)$/.exec(w.core);
      if (m && m[2] in UNITS) {
        const [n, u] = [m[1], m[2]];
        const next = at(i + 1) ?? "";
        if (u === "s" || u === "t") return null; // "90s" is a decade as often as a duration, "2t" a size
        if (u === "m" && /^\d+h$/.test(at(i - 1) ?? "")) return span(i, `${num(n)} ${n === "1" ? "minute" : "minutes"}`);
        if (u === "m" && !LENGTH_ADJ.has(next)) return null; // "5m" is as often five million
        if (u === "g" && NETWORK.has(next)) return null;
        return span(i, `${num(n)} ${unitName(u, n)}`);
      }
      if (!(w.core in UNITS) && w.core !== "sq") return null;
      let k = i - 1;
      if (at(k) === "sq") k--;
      if (!(NUM.test(at(k) ?? "") && !ws[k].post)) return null;
      const n = at(k)!;
      if (w.core === "sq") return AREA.has(at(i + 1) ?? "") ? span(i, "square", "auto") : null;
      if (k < i - 1) return AREA.has(w.core) ? span(i, unitName(w.core, "2"), "auto") : null;
      // "in" is the preposition unless a length is plainly meant: "5 ft 10 in", "12 in. long".
      if (w.core === "in" && !(at(i - 2) === "ft" || LENGTH_ADJ.has(at(i + 1) ?? ""))) return null;
      if (/^[WVL]$/.test(w.core) && (isCap(at(i + 1)) || compass(i))) return null; // "Route 20 W Main", "1200 W. 5th Ave."
      return span(i, unitName(w.core, n), "auto");
    },
    // Phone numbers, digit by digit: "+1 415 555 0199", "(555) 123-4567", "555-123-4567", "555-1234".
    (w, i) => {
      const c = w.core;
      const local = (s: string | undefined) => !!s && /^[2-9]\d\d-\d{4}$/.test(s) && !/^\d\d0-\d{3}0$/.test(s);
      if (/^\+\d{1,3}$/.test(c) && /^\d{2,5}$/.test(at(i + 1) ?? "")) {
        const run = [span(i, "plus " + digits(c.slice(1)))];
        for (let k = i + 1; /^\d{2,5}$/.test(at(k) ?? "") && !ws[k - 1].post; k++) run.push(span(k, digits(at(k)!)));
        return run;
      }
      const group = (s: string) => s.split("-").map(digits).join(", ");
      if (/^\d{3}$/.test(c) && text[ws[i].start] === "(" && /^\d{3}-\d{4}$/.test(at(i + 1) ?? ""))
        return [span(i, digits(c)), span(i + 1, group(at(i + 1)!))];
      return /^[2-9]\d\d-\d{3}-\d{4}$/.test(c) || local(c) ? span(i, group(c)) : null;
    },
    // Ranges: "3-7", "2019–2023", "$5-10", "15%-20%". Only rising pairs, so scores and phone numbers stay.
    (w, i) => {
      const m = /^([$£€]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(%?)[-–]([$£€]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(%?)$/.exec(w.core);
      if (!m) return null;
      const [a, b] = [m[2], m[5]].map((s) => +s.replace(/,/g, ""));
      const len = (s: string) => s.replace(/\..*/, "").length;
      if (!(a < b) || /^0\d/.test(m[2]) || /^0\d/.test(m[5])) return null;
      if (!m[2].includes(",") && (len(m[2]) > 4 || len(m[5]) > 4)) return null;
      if (m[2] === "1" && /^8\d\d$/.test(m[5])) return null; // 1-800

      return span(i, `${num(m[2])} to ${m[1] || m[4]}${num(m[5])}${m[3] || m[6]}`);
    },
    // Fractions, "2 1/2", and "24/7".
    (w, i) => {
      if (w.core === "24/7") return span(i, "twenty-four seven");
      const m = /^(\d{1,2})\/(\d{1,2})$/.exec(w.core);
      if (!m) return null;
      const [a, b] = [+m[1], +m[2]];
      const names: Record<number, string> = { 2: "half", 3: "third", 4: "quarter" };
      if (!(a >= 1 && a < b && ((b >= 2 && b <= 10) || b === 12 || b === 16))) return null;
      const one = names[b] ?? ordinal(b).replace(/^\w+-/, "");
      const word = a === 1 ? one : one === "half" ? "halves" : one + "s";
      if (/^\d+$/.test(at(i - 1) ?? "") && !ws[i - 1].post) return span(i, `and ${a === 1 ? "a" : cardinal(a)} ${word}`);
      // "4/5" and "8/10" are scores more often than fractions, unless "of" follows.
      if ((b === 5 || b === 10) && at(i + 1) !== "of") return span(i, `${cardinal(a)} out of ${cardinal(b)}`);
      return span(i, `${cardinal(a)} ${word}`);
    },
    // An ordinal day next to a month name: "Dec. 2" is "December second", "2 May" "the second of May".
    (w, i) => {
      if (!day(w.core) || w.post.startsWith(":")) return null;
      const d = +w.core;
      const prev = at(i - 1);
      // "In December 3 people came" is a count: the day reading needs a year, punctuation or a word that
      // plainly follows a date.
      const dated = w.post || /^\d{4}$/.test(at(i + 1) ?? "") || !at(i + 1) || DATE_NEXT.has(at(i + 1)!);
      if (month(prev) && !ws[i - 1].post.includes(",") && !(prev === "May" && ends(i - 2)) && dated)
        return span(i, british ? `the ${ordinal(d)}` : ordinal(d));
      if (month(at(i + 1)) && !w.post) return span(i, `the ${ordinal(d)} of`);
      return null;
    },
    // A house number of three digits is said in two parts by an American voice: "at 418 Maple St." is "four
    // eighteen". It needs a street after one to three names, and before it "at", "to", "is", a comma or a colon
    // (or nothing before and nothing after: a line of an address). "Over 150 Wall Street firms" is a count.
    (w, i) => {
      if (british || !/^[1-9]\d\d$/.test(w.core) || w.post) return null;
      let k = i + 1;
      const name = (j: number) => (isCap(at(j)) || /^\d+(?:st|nd|rd|th)$/.test(at(j) ?? "")) && !STREET_WORDS.has(at(j)!);
      while (k < i + 4 && name(k) && (!ws[k].post || (ws[k].post === "." && at(k)! in COMPASS))) k++;
      if (k === i + 1 || !STREET_WORDS.has(at(k) ?? "")) return null;
      const placed = i > 0 ? /^(?:at|to|is|visit)$/i.test(at(i - 1)!) || /[,:]$/.test(ws[i - 1].post) : !!ws[k].post || !at(k + 1);
      if (!placed) return null;
      const [hundreds, rest] = [+w.core[0], +w.core.slice(1)];
      return span(i, rest === 0 ? `${ONES[hundreds]} hundred` : `${ONES[hundreds]} ${rest < 10 ? "oh " : ""}${cardinal(rest)}`);
    },
    // A state after a town, and the postal code after it digit by digit: "Austin, TX", "Portland, OR 97201".
    (w, i) => {
      const town = at(i - 1);
      if (!(w.core in STATES) || !isCap(town) || ws[i - 1].post !== "," || /^\p{Lu}+$/u.test(town!)) return null;
      const code = !w.post && /^\d{5}(?:-\d{4})?$/.test(at(i + 1) ?? "");
      if (!code) {
        // Without the postal code the clause has to end here, and nothing may point to a thing or to a list of
        // acronyms: "On the Mac, AR, VR and more", "X-ray, CT, and MRI".
        const after = /^(?:and|or)$/.test(at(i + 1) ?? "") ? at(i + 2) : at(i + 1);
        const closed = (!!w.post || !at(i + 1)) && !/^\p{Lu}{2,}$/u.test(after ?? "") && !/^(?:the|a|an|your|my|our|this|that)$/i.test(at(i - 2) ?? "");
        if (!closed || STATE_NEEDS_CODE.has(w.core) || (STATE_WORDS.has(w.core) && ends(i - 2))) return null;
      }
      const state = span(i, STATES[w.core]);
      const spell = (s: string) => digits(s).replaceAll("zero", "oh"); // "nine oh two one oh"
      return code ? [state, span(i + 1, at(i + 1)!.split("-").map(spell).join(", "))] : state;
    },
    // Abbreviations.
    (w, i) => {
      const c = w.core;
      const dot = w.post[0] === ".";
      const next = at(i + 1);
      const digit = /^\d/.test(next ?? "");
      if (c in MONTH_ABBR && (day(next) || /^\d{4}$/.test(next ?? "") || (day(at(i - 1)) && !ws[i - 1].post)))
        return span(i, MONTHS[MONTH_ABBR[c] - 1], "auto");
      if (c in DAY_ABBR && (dot || w.post[0] === ",")) {
        // "Sat.", "Sun." and "Wed." are words too: they need an unambiguous day, a month or a date beside them.
        const near = [at(i - 1), at(i + 1), at(i - 2), at(i + 2)].some((s) => !!s && ((s in DAY_ABBR && !/^(?:Sat|Sun|Wed)$/.test(s)) || month(s) || day(s)));
        // Before the rest of a date ("Mon. Dec. 2", "Mon. May 5") the full stop is the abbreviation's.
        const dated = !!next && (next in MONTH_ABBR || (month(next) && day(at(i + 2))));
        if (!/^(?:Sat|Sun|Wed)$/.test(c) || near) return span(i, DAY_ABBR[c], dated ? "always" : "auto");
      }
      // A street name before it: "Main St.", "5th Ave."; a sentence-initial capital only counts when no name follows.
      const street = /^\d+(?:st|nd|rd|th)$/.test(at(i - 1) ?? "") || nameBefore(i) || (isCap(at(i - 1)) && !ws[i - 1].post && !isCap(next));
      // Before a lower-case word "St." cannot be "saint", but "Dr." can still be the doctor ("Ask Dr. about it").
      // A house number settles it whatever follows: "418 Maple St. Schenectady", "12 Elm Dr. Friday".
      const named = c === "St" ? street : nameBefore(i) || /^\d+(?:st|nd|rd|th)$/.test(at(i - 1) ?? "");
      if (/^(?:St|Dr)$/.test(c) && (housed(i) || (named && (!isCap(next) || OPENERS.has(next!)))))
        return span(i, c === "St" ? "street" : "drive", "auto");
      if (c in STREETS && (street || housed(i))) return span(i, STREETS[c], "auto");
      if (dot && compass(i)) return span(i, COMPASS[c], "always");
      if (c in ROADS) return span(i, ROADS[c], "auto");
      if ((c === "Jr" || c === "Sr") && isCap(at(i - 1))) return span(i, c === "Jr" ? "junior" : "senior", "auto");
      if (!dot) return c === "w/" && next ? span(i, "with") : c === "w/o" && next ? span(i, "without") : null;
      if (c in TITLES && isCap(next)) return span(i, c === "Hon" && british ? "honourable" : TITLES[c], "always");
      const before: Record<string, string> = {
        no: "number", vol: "volume", Vol: "volume", pp: "pages", p: "page", fig: "figure", Fig: "figure",
        Apt: "apartment", apt: "apartment", Ste: "suite", No: "number", Jct: "junction", jct: "junction",
      };
      if (c in before && digit) return span(i, before[c], "always");
      if (/^[Ee]st$/.test(c) && digit) return span(i, /^1[5-9]\d\d$|^20\d\d$/.test(next!) ? "established" : "estimated", "always");
      // "etc." and "dept." are read right but their stop becomes a pause in mid-sentence; "auto" keeps it there.
      const any: Record<string, string> = {
        approx: "approximately", govt: "government", Govt: "government", cf: "compare", etc: "etc", dept: "department",
      };
      return c in any ? span(i, any[c], "auto") : null;
    },
    // Decimals that end in zero, which the dictionary shortens: "3.10" is not "three point one".
    (w, i) => (/^[-−]?\d+\.\d*0$/.test(w.core) && !CURRENCY_WORDS.has(at(i + 1) ?? "") ? span(i, num(w.core)) : null),
    // A product can be a dotted name, a possessive, or a word the tokenizer otherwise treats as prose.
    (w, i) => {
      if (w.core === "VS" && !w.post && /^Code(?:['’]s)?$/.test(at(i + 1) ?? "")) return span(i, "V S");
      const product = /^(ASP\.NET|\.NET|(?:Node|Next|Vue|React|Nuxt|Three)\.js|[CF]#)(['’]s)?$/i.exec(w.core);
      if (product) {
        const base = product[1];
        const say = /\.net$/i.test(base) ? (base.length > 4 ? "A S P dot net" : "dot net")
          : base.endsWith("#") ? base[0].toUpperCase() + " sharp" : base.slice(0, -3) + " dot JS";
        return span(i, say + (product[2] ? "'s" : ""));
      }
      const uuid = /^uuidv([1-8])$/i.exec(w.core);
      if (uuid) return span(i, `UUID version ${ONES[+uuid[1]]}`);
      const version = /^v(\d{1,3})$/.exec(w.core);
      if (version) return span(i, "version " + cardinal(+version[1]));
      return null;
    },
    // IP addresses, versions, and dotted file and domain names.
    (w, i) => {
      const c = w.core;
      const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(c);
      if (ip && ip.slice(1).every((p) => +p <= 255)) return span(i, ip.slice(1).map(digits).join(" dot "));
      const v = /^([vV]?)(\d+(?:\.\d+)+)(?:-([a-z]+)\.?(\d*))?$/.exec(c);
      if (v && (v[1] ? true : v[2].split(".").length > 2) && !/\.\d{4}$/.test(v[2])) {
        const parts = v[2].split(".").map((p) => (/^0\d/.test(p) ? digits(p) : cardinal(+p))).join(" point ");
        const tag = v[3] ? ` ${v[3] === "rc" ? "RC" : v[3]}${v[4] ? " " + cardinal(+v[4]) : ""}` : "";
        return span(i, `${v[1] ? "version " : ""}${parts}${tag}`);
      }
      const url = /^(?:https?:\/\/)?(\.?[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*)((?:\/[\w-]+)*\/?)$/.exec(c);
      if (!url || !url[1].includes(".")) return null;
      const parts = url[1].split(".");
      const last = parts[parts.length - 1];
      // A path only follows a domain, never a file name.
      if (!(last in (url[2] ? DOMAINS : DOTTED))) return null;
      const said = parts.map((p) => (p === "" ? "" : (PART[p] ?? p))).join(" dot ").trim();
      const path = url[2].split("/").filter(Boolean).map((p) => "slash " + p).join(" ");
      return span(i, path ? `${said} ${path}` : said);
    },
    // Roman numerals, only where the word before makes them a number.
    (w, i) => {
      const c = w.core;
      if (c === "WWI" || c === "WWII") return span(i, c === "WWI" ? "World War One" : "World War Two");
      if (!ROMAN.test(c) || ws[i - 1]?.post) return null;
      const prev = at(i - 1) ?? "";
      const n = roman(c);
      const single = c.length === 1;
      if (single && !/[IVX]/.test(c)) return null;
      if (RULERS.has(prev) && c !== "I")
        return span(i, `the ${ordinal(n).replace(/^\w/, (x) => x.toUpperCase())}`);
      if (NUMBERED.has(prev.toLowerCase()) && (/[IVX]/.test(c) || prev.toLowerCase() === "bowl")) {
        if (single && !(isCap(prev) && STRONG.has(prev.toLowerCase()))) return null;
        return span(i, cardinal(n));
      }
      // A title before a numeral: "Rocky II", "Final Fantasy VII". "Start IV fluids" is medicine, "VI" an editor.
      if (!single && /^[IVX]+$/.test(c) && isCap(prev) && (nameBefore(i) || !/^(?:IV|VI)$/.test(c))) return span(i, cardinal(n));
      return null;
    },
    // Digit strings that are not quantities: codes, leading zeros, long ids, '08.
    (w, i) => {
      const c = w.core;
      const yy = /^['’]0(\d)$/.exec(c);
      if (yy) return span(i, "oh " + ONES[+yy[1]]);
      if (!/^\d+$/.test(c)) return null;
      const prev = at(i - 1) ?? "";
      const id = ID_CUES.has(prev) || ((/^(?:number|no|#)$/i.test(prev)) && ID_NOUNS.has((at(i - 2) ?? "").toLowerCase()));
      if (/^0\d/.test(c) || c.length >= 10 || (id && c.length >= 4)) return span(i, digits(c));
      // The rest of a phone number after a group with a leading zero: "020 7946 0018", "07700 900123".
      const lead = (k: number) => /^0\d{2,4}$/.test(at(k) ?? "") && !ws[k].post;
      if (/^\d{3,8}$/.test(c) && (lead(i - 1) || (/^\d{3,4}$/.test(prev) && !ws[i - 1].post && lead(i - 2)))) return span(i, digits(c));
      return null;
    },
    // Symbols.
    (w, i) => {
      const c = w.core;
      if (Object.hasOwn(CHEMICALS, c)) return span(i, CHEMICALS[c]);
      if (Object.hasOwn(CODES, c.toLowerCase())) return span(i, CODES[c.toLowerCase()]);
      let m = /^#(\d+)$/.exec(c);
      if (m) return span(i, `number ${m[1]}`);
      if (/^[A-G]#$/.test(c)) return span(i, `${c[0]} sharp`);
      if ((m = /^x([2-9]|10)$/.exec(c))) return span(i, `times ${m[1]}`); // not x86 or x64
      if ((m = /^(\d+)x(\d+)$/.exec(c))) return span(i, `${m[1]} by ${m[2]}`);
      if ((m = /^(\d+)\^(\d+)$/.exec(c))) return span(i, `${m[1]} to the power of ${m[2]}`);
      if ((m = /^(\d+)\*(\d+)$/.exec(c))) return span(i, `${m[1]} times ${m[2]}`);
      if ((m = /^~(\d[\d,.]*%?)$/.exec(c))) return span(i, `about ${m[1]}`);
      if (/^[B-F][+-]$/.test(c) && /^(?:a|an|got|get|grade)$/i.test(at(i - 1) ?? ""))
        return span(i, `${c[0]} ${c[1] === "+" ? "plus" : "minus"}`);
      const operand = (s: string | undefined) => !!s && /^[\p{L}\d][\p{L}\d.,]*$/u.test(s);
      if (c === "*" && /^\d/.test(at(i - 1) ?? "") && /^\d/.test(at(i + 1) ?? "")) return span(i, "times");
      if (c in OPERATORS && operand(at(i - 1)) && operand(at(i + 1)) && !ws[i - 1].post) return span(i, OPERATORS[c]);
      return null;
    },
  ];

  for (let i = 0, last = 0; i < ws.length; i++) {
    if (ws[i].start < last || !ws[i].core || ws[i].linked) continue;
    for (const rule of rules) {
      const r = rule(ws[i], i);
      if (!r) continue;
      for (const x of Array.isArray(r) ? r : [r]) if (x.start >= last && x.end > x.start) out.push(x), (last = x.end);
      break;
    }
  }
  return out;
}
