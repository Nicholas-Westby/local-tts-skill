// readings(): which stretches of a script are said differently, and what is said for them.
// Each case is text -> the expected [span, say] pairs; an empty list means the text is read as written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readings } from "../local-tts/scripts/lib/spoken.ts";

type Case = [string, [string, string][]];

const said = (text: string, british = false) => readings(text, british).map((r): [string, string] => [text.slice(r.start, r.end), r.say]);

function table(name: string, cases: Case[], british = false) {
  test(name, () => {
    for (const [text, want] of cases) assert.deepEqual(said(text, british), want, text);
  });
}

table("units after a number", [
  ["I ran 5 km this morning.", [["km", "kilometers"]]],
  ["I ran 5km this morning.", [["5km", "5 kilometers"]]],
  ["It is 1 km away.", [["km", "kilometer"]]],
  ["He weighs 50 kg.", [["kg", "kilograms"]]],
  ["The crane weighs 12.5 t and lifts 1 t.", [["t", "tonnes"], ["t", "tonne"]]],
  ["Sizes 2t to 5t, and cross the t.", []],
  ["The audio is sampled at 24 kHz.", [["kHz", "kilohertz"]]],
  ["The latency is 250 ms, then 20ms.", [["ms", "milliseconds"], ["20ms", "20 milliseconds"]]],
  ["Add 8 oz of milk and 10 mL of water.", [["oz", "ounces"], ["mL", "milliliters"]]],
  ["The bulb draws 20 W.", [["W", "watts"]]],
  ["The board runs on 5V.", [["5V", "5 volts"]]],
  ["It's 72°F outside, or -5°C.", [["72°F", "72 degrees Fahrenheit"], ["-5°C", "-5 degrees Celsius"]]],
  ["Bake at 350 °F for 20 min.", [["°F", "degrees Fahrenheit"], ["min", "minutes"]]],
  ["He is 6'2\" tall.", [["6'2\"", "six foot two"]]],
  ["She is 5 ft 10 in tall.", [["ft", "feet"], ["in", "inches"]]],
  ["Cut a board 12 in. long.", [["in.", "inches"]]],
  ["The wind blew at 3 m/s on a 50 km/h road.", [["m/s", "meters per second"], ["km/h", "kilometers per hour"]]],
  ["The room is 20 sq ft.", [["sq", "square"], ["ft", "feet"]]],
  ["The file is 512MB, the drive 2 TB.", [["512MB", "512 megabytes"], ["TB", "terabytes"]]],
  ["The battery is 5000 mAh.", [["mAh", "milliamp hours"]]],
  ["The movie runs 1h 30m.", [["1h", "1 hour"], ["30m", "30 minutes"]]],
  ["The beam is 3m long.", [["3m", "3 meters"]]],
  ["Use 1.20 mm wire.", [["1.20", "1 point two zero"], ["mm", "millimeters"]]],
  ["Add 5g of salt.", [["5g", "5 grams"]]],
  // The stop stays outside the span when the sentence ends there, inside when it goes on.
  ["Bake for 30 min. Then let it cool.", [["min", "minutes"]]],
  ["Bake for 30 min. at most.", [["min.", "minutes"]]],
  // Not units.
  ["It rained 2 in today.", []],
  ["One in 5 people agree.", []],
  ["The clip is 90s long, like the 90s.", []],
  ["It has 5m users.", []],
  ["Our 5g network is fast.", []],
  ["Take Route 20 W Main Street.", []],
  ["He won 5 in a row.", []],
]);

table("ranges", [
  ["Expect 10-20 minutes of setup.", [["10-20", "10 to 20"]]],
  ["Read pages 3-7 before class.", [["3-7", "3 to 7"]]],
  ["She served as mayor 2019–2023.", [["2019–2023", "2019 to 2023"]]],
  ["Expect to pay $5-10 for parking.", [["$5-10", "5 to $10"]]],
  ["It costs $10–$20.", [["$10–$20", "10 to $20"]]],
  ["Raise it 15%-20%, or 10-15%.", [["15%-20%", "15 to 20%"], ["10-15%", "10 to 15%"]]],
  ["Read 500-1000 words and 1,000-2,000 more.", [["500-1000", "500 to 1000"], ["1,000-2,000", "1,000 to 2,000"]]],
  // Scores, seasons, phone numbers, ids and dates are not ranges.
  ["We won 3-2 in the 2019-20 season.", []],
  ["The office is open 9-5 daily.", []],
  ["Call 1-800 now, see COVID-19 and ISBN 978-3-16-148410-0.", []],
  ["Use 01-05 as the code.", []],
]);

table("fractions", [
  ["Add 1/2 a teaspoon of salt.", [["1/2", "one half"]]],
  ["It takes 2 1/2 hours to get there.", [["1/2", "and a half"]]],
  ["About 3/4 of users agreed.", [["3/4", "three quarters"]]],
  ["Add 1/4 cup and 2/3 cup and 3/8 inch.", [["1/4", "one quarter"], ["2/3", "two thirds"], ["3/8", "three eighths"]]],
  ["It was rated 4/5 and 1/10 of them left.", [["4/5", "four out of five"], ["1/10", "one tenth"]]],
  ["Support is open 24/7.", [["24/7", "twenty-four seven"]]],
  ["Use a 50/50 split, the and/or rule and 9/11.", []],
]);

table("clock times and ratios", [
  ["We arrive at five AM and leave at ten PM.", [["AM", "a.m"], ["PM", "p.m"]]],
  ["I AM here, and so is the PM.", []],
  ["The alarm went off at 12:05.", [["12:05", "twelve oh five"]]],
  ["At 9:00 we start.", [["9:00", "nine o'clock"]]],
  ["Is it 3:00 or 3:15?", [["3:00", "three o'clock"], ["3:15", "three fifteen"]]],
  ["The store opens at 9:00 a.m. and 3:30 PM.", [["9:00", "nine"], ["3:30", "three thirty"]]],
  ["At 7:45pm we start, at 9:30a.m. tomorrow.", [["7:45pm", "seven forty-five p.m"], ["9:30a.m.", "nine thirty a.m"]]],
  ["Doors open at 9am sharp.", [["9am", "nine a.m"]]],
  ["The shift ends at 17:00 or 24:00.", [["17:00", "seventeen hundred"], ["24:00", "twenty-four hundred"]]],
  ["Her best time was 1:02:33.", [["1:02:33", "one oh two thirty-three"]]],
  ["The odds are 3:1 against us.", [["3:1", "three to one"]]],
  ["The ratio is 16:9.", [["16:9", "sixteen to nine"]]],
  ["Use a ratio of 16:10.", [["16:10", "sixteen to ten"]]],
  ["Open localhost:8080 or localhost:3000.", [["localhost:8080", "localhost colon 80 80"], ["localhost:3000", "localhost colon 3000"]]],
  // A verse reference with a name before it is not a ratio.
  ["Read Genesis 1:1 tonight.", []],
  ["Note: this is it.", []],
]);

table("dotted names, versions and addresses", [
  ["The server runs Node.js.", [["Node.js", "Node dot JS"]]],
  ["It targets .NET and ASP.NET.", [[".NET", "dot net"], ["ASP.NET", "A S P dot net"]]],
  ["Visit example.com or www.example.com today.", [["example.com", "example dot com"], ["www.example.com", "W W W dot example dot com"]]],
  ["Go to https://example.com/docs for more.", [["https://example.com/docs", "example dot com slash docs"]]],
  ["Read the guide at docs.python.org.", [["docs.python.org", "docs dot python dot org"]]],
  // an extension is given in capitals and read by the dictionary or the terms table: a respelling ("jason") says another word
  ["Open README.md, then index.html and config.json.", [["README.md", "README dot MD"], ["index.html", "index dot HTML"], ["config.json", "config dot JSON"]]],
  ["Edit docker-compose.yml, data.jsonl and clip.wav.", [["docker-compose.yml", "docker-compose dot YAML"], ["data.jsonl", "data dot JSONL"], ["clip.wav", "clip dot WAV"]]],
  ["We released v2.1.0 today.", [["v2.1.0", "version two point one point zero"]]],
  ["Download version 1.2.3-beta or 2.0.0-rc1.", [["1.2.3-beta", "one point two point three beta"], ["2.0.0-rc1", "two point zero point zero RC one"]]],
  ["The router is at 192.168.1.1.", [["192.168.1.1", "one nine two dot one six eight dot one dot one"]]],
  ["Mail jane.doe@example.org, call JSON.parse, see e.g. the U.S. and Ph.D. rules.", []],
  ["It ended.Then it began.", []],
]);

table("decimals that end in zero", [
  ["Python 3.10 is out.", [["3.10", "3 point one zero"]]],
  ["The version is 2.0.", [["2.0", "2 point zero"]]],
  ["It cost $3.10 or 2.50 euros, and 3.5 is fine.", []],
]);

table("abbreviations", [
  ["The event is on Dec. 2, 2026.", [["Dec.", "December"], ["2", "second"]]],
  ["The update ships Mon., Dec. 7.", [["Mon.", "Monday"], ["Dec.", "December"], ["7", "seventh"]]],
  ["The class meets Mon. and Tues.", [["Mon.", "Monday"], ["Tues", "Tuesday"]]],
  // before the rest of a date the stop is the abbreviation's, so the sentence goes on
  ["It ends on Mon. Dec. 2. Then we rest.", [["Mon.", "Monday"], ["Dec.", "December"], ["2", "second"]]],
  ["Come on Tues. June 5 at noon.", [["Tues.", "Tuesday"], ["5", "fifth"]]],
  ["We met on Mon. May I come again?", [["Mon", "Monday"]]],
  ["The sale starts Jan 5 and ends Feb. 28.", [["Jan", "January"], ["5", "fifth"], ["Feb.", "February"], ["28", "twenty-eighth"]]],
  ["We met on March 3 at noon.", [["3", "third"]]],
  ["In December 3 people came.", []],
  ["She lives on Main St. near the park.", [["St.", "street"]]],
  ["We met on Main St. Then we left.", [["St", "street"]]],
  ["Main St. is closed.", [["St.", "street"]]],
  ["He lives at 42 Mulholland Dr. in the hills.", [["Dr.", "drive"]]],
  ["Turn left on Fifth Ave. after the bridge, then Sunset Blvd.", [["Ave.", "avenue"], ["Blvd", "boulevard"]]],
  // a house number settles "St." and "Dr." whatever follows; a year does not
  ["We are at 418 Maple St. Schenectady, NY 12305.", [["418", "four eighteen"], ["St", "street"], ["NY", "New York"], ["12305", "one two three oh five"]]],
  // a three-digit house number in two parts; a count before a street's name is not one
  ["Visit 205 Oak Ave., then 432 Fifth Avenue, to 110 N. Main St.", [["205", "two oh five"], ["Ave.", "avenue"], ["110", "one ten"], ["N.", "north"], ["St", "street"]]],
  ["Over 150 Wall Street firms and the 418 Park Avenue residents.", []],
  // a link keeps its own reading, and its neighbours are read as if it were plain text
  ["Find us at [418](=four one eight) Maple St., Schenectady, [NY](=New York) [12305](=one two three oh five).", [["St.", "street"]]],
  ["At 9 [Elm](/ˈɛlm/) Dr. Friday, in [Austin](/ˈɔstᵊn/), TX 78701.", [["Dr", "drive"], ["TX", "Texas"], ["78701", "seven eight seven oh one"]]],
  ["Meet at 12 Elm Dr. Friday at noon.", [["Dr", "drive"]]],
  ["See 40 N. Main St. Springfield, at 1200 W. 5th Ave. in Gary.", [["N.", "north"], ["St", "street"], ["W.", "west"], ["Ave.", "avenue"]]],
  ["In 1980 Mount St. Helens erupted. In 2019 Jill St. John spoke. At 5 Mount St. Helens Road.", []],
  ["In 1941 W. H. Auden wrote it. Size 9 W. Smith said so.", []],
  ["He lives at 9 Oak Ct. now, off Hwy. 61, past Ft. Worth and Mt. Hood on Rte. 9.", [["Ct.", "court"], ["Hwy.", "highway"], ["Ft.", "fort"], ["Mt.", "mount"], ["Rte.", "route"]]],
  // British postcodes, junctions and phone numbers
  ["Post it to SE1 7AT, N1 9BE or NE66 1TU. The PS5 1TB model, and an M2 2TB drive.", [["7AT", "seven A.T"], ["9BE", "nine B.E"], ["1TU", "one T.U"], ["1TB", "1 terabyte"], ["2TB", "2 terabytes"]]],
  ["Leave the M25 at Jct. 4 and ring 020 7946 0018 or 07700 900123.", [["Jct.", "junction"], ["020", "zero two zero"], ["7946", "seven nine four six"], ["0018", "zero zero one eight"], ["07700", "zero seven seven zero zero"], ["900123", "nine zero zero one two three"]]],
  // a state after a town: with the postal code, or where the clause ends
  ["Dr. Lee lives on Lake Dr. in Austin, TX.", [["Dr.", "drive"], ["TX", "Texas"]]],
  ["Write to Box 12, Portland, OR 97201-4410. We are based in Portland, OR.", [["OR", "Oregon"], ["97201-4410", "nine seven two oh one, four four one oh"], ["OR", "Oregon"]]],
  ["Visit St. Louis, MO, then East St. Louis, IL.", [["MO", "Missouri"], ["IL", "Illinois"]]],
  ["Call Tulsa, OK 74103 now. Sure, OK. Thanks, Sam, OK, fine.", [["OK", "Oklahoma"], ["74103", "seven four one oh three"]]],
  ["Ana Ruiz, MD, will speak. Look, Sam, IN the box. Portland, OR.", []],
  ["For Dr. Kim, CT scans are routine. On the Mac, AR, VR and more. An X-ray, CT, and MRI. At Apple, AR is a priority.", []],
  ["It's at 10 Mill Rd., Apt. 4B.", [["Rd.", "road"], ["Apt.", "apartment"]]],
  ["Our office is at Ste. 200.", [["Ste.", "suite"]]],
  ["Martin Luther King Jr. spoke; John Smith, Sr. founded it.", [["Jr.", "junior"], ["Sr.", "senior"]]],
  ["Prof. Chen gave the lecture.", [["Prof.", "professor"]]],
  ["Gen. Smith met Gov. Brown, Sen. Warren and Rev. King.", [["Gen.", "general"], ["Gov.", "governor"], ["Sen.", "senator"], ["Rev.", "reverend"]]],
  ["Lt. Col. Harris and Capt. Kirk retired in June.", [["Lt.", "lieutenant"], ["Col.", "colonel"], ["Capt.", "captain"]]],
  ["She scored 12 in the first rep. Then she rested.", []],
  ["Turn left at the col. The path drops from there.", []],
  ["See vol. 2, pp. 45-50 and fig. 3 on p. 9.", [["vol.", "volume"], ["pp.", "pages"], ["45-50", "45 to 50"], ["fig.", "figure"], ["p.", "page"]]],
  ["It is no. 5 on the list.", [["no.", "number"]]],
  ["The bakery was est. 1920 and holds est. 200 people.", [["est.", "established"], ["est.", "estimated"]]],
  ["It weighs approx. 3 kilograms; a govt. program, cf. figure two.", [["approx.", "approximately"], ["govt.", "government"], ["cf.", "compare"]]],
  ["Pack socks, etc. for the trip; call the HR dept. for help.", [["etc.", "etc"], ["dept.", "department"]]],
  ["Coffee w/ milk, tea w/o sugar.", [["w/", "with"], ["w/o", "without"]]],
  // Titles and saints are read right as they are.
  ["Ask Dr. Smith. Talk to Dr. Lee. Ask Dr. about it.", []],
  ["Visit St. Louis, then East St. Louis.", []],
  ["Mr. and Mrs. Smith, vs. the rest, e.g. here.", []],
  ["No. I won't go. Is it on? No.", []],
  ["I love the Sun. The Sat. morning shows were fun.", []],
  // "Sun." has only other ambiguous days within two words, so it is left as written.
  ["Open Fri., Sat. and Sun., closed Wed. 5 May.", [["Fri.", "Friday"], ["Sat.", "Saturday"], ["Wed.", "Wednesday"], ["5", "the fifth of"]]],
  ["May 5 is fine. I may 5 times.", []],
]);

table("roman numerals", [
  ["World War II ended in 1945.", [["II", "two"]]],
  ["World War I began in 1914.", [["I", "one"]]],
  ["Henry VIII had six wives.", [["VIII", "the Eighth"]]],
  ["Louis XIV built Versailles.", [["XIV", "the Fourteenth"]]],
  ["Pope John Paul II visited.", [["II", "the Second"]]],
  ["King Charles III was crowned.", [["III", "the Third"]]],
  ["Read Chapter IV tonight.", [["IV", "four"]]],
  ["The drug entered Phase III trials.", [["III", "three"]]],
  ["She has type II diabetes.", [["II", "two"]]],
  ["Super Bowl LVIII was in Las Vegas.", [["LVIII", "fifty-eight"]]],
  ["Final Fantasy VII is a classic.", [["VII", "seven"]]],
  ["Rocky II was a hit.", [["II", "two"]]],
  ["Apollo XI landed on the moon.", [["XI", "eleven"]]],
  ["He fought in WWII.", [["WWII", "World War Two"]]],
  // The pronoun, letters, drips and clothing sizes.
  ["In part I think so, and Elizabeth I was told.", []],
  ["Start IV fluids now. The nurse set an IV.", []],
  ["Buy the iPhone X. It ran Mac OS X.", []],
  ["Washington DC, Class C, Vitamin D, size XL and a CD.", []],
  ["Plan A failed, so we tried plan B.", []],
]);

table("money", [
  ["The company is valued at $2B.", [["$2B", "2 billion dollars"]]],
  ["Revenue hit $3.4bn last year.", [["$3.4bn", "3.4 billion dollars"]]],
  ["They spent $500K on ads.", [["$500K", "500 thousand dollars"]]],
  ["It costs $5m, or £1.2bn.", [["$5m", "5 million dollars"], ["£1.2bn", "1.2 billion pounds"]]],
  ["The budget is 2.5M dollars.", [["2.5M", "2.5 million"]]],
  ["The bowl costs ¥500, the tip ¥1.", [["¥500", "500 yen"], ["¥1", "1 yen"]]],
  ["Gas is $3.459 a gallon.", [["$3.459", "3.459 dollars"]]],
  ["The plan costs $9.99/month.", [["$9.99/month", "$9.99 per month"]]],
  ["It costs $5, €3.50 or £12.99; we have 5M users and a 4K TV.", []],
]);

table("digit strings", [
  ["Enter the code 007 to continue.", [["007", "zero zero seven"]]],
  ["Your PIN starts with 0042.", [["0042", "zero zero four two"]]],
  ["Call us at 555-123-4567 today.", [["555-123-4567", "five five five, one two three, four five six seven"]]],
  ["Call us at (555) 123-4567 today.", [["555", "five five five"], ["123-4567", "one two three, four five six seven"]]],
  ["Call 555-1234.", [["555-1234", "five five five, one two three four"]]],
  ["Call +1 415 555 0199 for support.", [["+1", "plus one"], ["415", "four one five"], ["555", "five five five"], ["0199", "zero one nine nine"]]],
  ["Mail it to ZIP code 94103.", [["94103", "nine four one zero three"]]],
  ["Your order number is 1029384756.", [["1029384756", "one zero two nine three eight four seven five six"]]],
  ["Quote order number 48213.", [["48213", "four eight two one three"]]],
  ["Back in '08 we started.", [["'08", "oh eight"]]],
  ["It sold 94103 copies, and the number 48213 is prime.", []],
]);

table("symbols", [
  ["We are the #1 choice.", [["#1", "number 1"]]],
  ["Write it in C# or F#.", [["C#", "C sharp"], ["F#", "F sharp"]]],
  ["Play it at x2 speed.", [["x2", "times 2"]]],
  ["We offer 24x7 support at 1920x1080.", [["24x7", "24 by 7"], ["1920x1080", "1920 by 1080"]]],
  ["It holds when a < b and x = 5.", [["<", "is less than"], ["=", "equals"]]],
  ["He got a C- on the test.", [["C-", "C minus"]]],
  ["Compute 5 * 3 and 2^10.", [["*", "times"], ["2^10", "2 to the power of 10"]]],
  ["It takes ~10 minutes.", [["~10", "about 10"]]],
  ["Drink more H2O, not CO2. R2D2 agrees.", [["H2O", "H two O"], ["CO2", "C O two"], ["R2D2", "R two D two"]]],
  ["Use IPv4 or ipv6, and turn on 2FA.", [["IPv4", "I P V four"], ["ipv6", "I P V six"], ["2FA", "two F A"]]],
  ["It builds for x86 and ARM64; B2B and P2P are fine.", []],
  ["Mac + PC, or a + sign.", [["+", "plus"], ["+", "plus"]]],
  ["> quoted text, C++ and -v are fine.", []],
]);

table("numeric dates (American)", [
  ["The meeting is on 12/02/2026.", [["12/02/2026", "December second, 2026"]]],
  ["The log entry is dated 2026-12-02.", [["2026-12-02", "December second, 2026"]]],
  ["It was 25/12/2024.", [["25/12/2024", "December twenty-fifth, 2024"]]],
  ["On 1/2 we start; reduce it by 1/2.", [["1/2", "January second"], ["1/2", "one half"]]],
]);

table("British voices", [
  ["The meeting is on 12/02/2026.", [["12/02/2026", "the twelfth of February 2026"]]],
  ["It was 12/25/2024.", [["12/25/2024", "the twenty-fifth of December 2024"]]],
  ["The event is on Dec. 2, 2026.", [["Dec.", "December"], ["2", "the second"]]],
  ["On 5 May 2026 we met.", [["5", "the fifth of"]]],
  ["I ran 5 km at 12:05.", [["km", "kilometres"], ["12:05", "twelve oh five"]]],
  ["Add 2 l of water.", [["l", "litres"]]],
], true);

// Ordinary prose: apostrophes, hyphens, quotes, capitals, names, initials, decimals, years, prices, e-mail.
table("ordinary prose is read as written", [
  ["It's a well-known fact that J. K. Rowling wrote seven books.", []],
  ["\"I can't,\" she said. \"Not today.\" He didn't answer.", []],
  ["In 1998, the U.S. economy grew by 4.5 percent, e.g. in tech.", []],
  ["The tickets cost $12.50 and £3, about 15% more than in 2019.", []],
  ["Email jane.doe@example.org or call Mr. Smith at 9 a.m. tomorrow.", []],
  ["Dr. Patel and St. Francis both went to the 2nd floor.", []],
  ["We'll meet at the cafe on Monday, then fly to New York on May 3rd.", []],
  ["Mary, I said no. I won't go back to the 1990s.", []],
  ["Rock 'n' roll isn't dead; it's merely resting.", []],
  ["Her score was 9.5 out of 10, and the vote was 5-4.", []],
  ["The co-op hired 3 new people in March.", []],
  ["A man walked in. I looked up. He was tall, maybe 40.", []],
  ["The FBI and NASA met in D.C. at 3 p.m. on the 4th of July.", []],
  ["He paid $1.2 million for 3 acres in 1925, 100 years ago.", []],
  ["The well-being of 1,000 people matters more than 2.5 million dollars.", []],
  ["The 49ers won the game 24-17 in front of 70,000 fans.", []],
  ["Take 2 in the morning and 2 at night, with water.", []],
  ["I think, therefore I am. So is he.", []],
  ["Victor and Henry I think are coming; Anne, I said, is not.", []],
  ["Chapter one begins in the U.K. on a cold, grey day in 1066.", []],
  ["She's 5 and he's 7; they're twins? No, they're not.", []],
  ["COVID-19 changed everything in 2020, and 4K TVs got cheap.", []],
  ["Let's go - now - before it's too late... OK?", []],
]);

test("every reading keeps the contract", () => {
  const texts = [
    "Meet at (12:05), on Main St. Then [St.](=saint) left 5km. \"3/4\" of 2019–2023's 1,000-2,000 km/h at v2.1.0; e.g.",
    "Call +1 415 555 0199, (555) 123-4567 or 007. Henry VIII's 72°F; ¥500, $2B. a < b. C#. WWII. 9am. Node.js.",
  ];
  for (const text of texts) {
    let last = 0;
    for (const r of readings(text, false)) {
      assert.ok(r.start >= last && r.end > r.start, `order at ${r.start}`);
      assert.doesNotMatch(text.slice(r.start, r.end), /[\s[\]]/);
      assert.doesNotMatch(r.say, /[()[\]]/);
      last = r.end;
    }
  }
});

test("a 5,000-word script takes a few milliseconds", () => {
  const sample = "Meet at 12:05 on Main St. near the park, run 5 km, read pages 3-7 of Node.js v2.1.0 and pay $2B. ";
  const text = sample.repeat(Math.ceil(5000 / sample.split(" ").length));
  readings(text, false);
  const t = performance.now();
  readings(text, false);
  assert.ok(performance.now() - t < 100, `${performance.now() - t} ms`);
  const t2 = performance.now();
  readings("1".repeat(50000) + " " + "a.".repeat(20000) + " " + ":9".repeat(20000), false);
  assert.ok(performance.now() - t2 < 100, "pathological input");
});

table("product names in context and alphanumeric shortcuts", [
  ["Try VS Code with ASP.NET's C# tools.", [["VS", "V S"], ["ASP.NET's", "A S P dot net's"], ["C#", "C sharp"]]],
  ["We ship Vue.js, Next.js and Three.js.", [["Vue.js", "Vue dot JS"], ["Next.js", "Next dot JS"], ["Three.js", "Three dot JS"]]],
  ["K8s uses UUIDv7 in v12.", [["K8s", "K eight S"], ["UUIDv7", "UUID version seven"], ["v12", "version twelve"]]],
  ["Review a11y, i18n and l10n.", [["a11y", "accessibility"], ["i18n", "internationalization"], ["l10n", "localization"]]],
  ["Try [VS](=versus) Code and [.NET](=the framework).", []],
]);
