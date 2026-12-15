// End-to-end tests of the scripts with the real models. Run `node local-tts/scripts/setup.ts` first
// (add --int8 to include the 8-bit test). Takes a few minutes.
//   node --test tests/pipeline.test.ts
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { concat, readWav, silence, writeWav } from "../local-tts/scripts/lib/audio.ts";
import { HOME, MODELS } from "../local-tts/scripts/lib/paths.ts";
import { PERSONAS } from "../local-tts/scripts/lib/personas.ts";

const scripts = fileURLToPath(new URL("../local-tts/scripts/", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/scripts/${name}.txt`, import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "pipeline-"));
const skip = existsSync(join(MODELS, "kokoro-v1.0.onnx")) ? false : "models not installed: run node local-tts/scripts/setup.ts";

function run(script: string, ...args: string[]) {
  const result = spawnSync("node", [join(scripts, script), ...args], { encoding: "utf8" });
  return { status: result.status, out: result.stdout, err: result.stderr };
}
const sidecar = (wav: string) => JSON.parse(readFileSync(wav.replace(/\.wav$/, ".json"), "utf8"));

test("say and check: a short text becomes a WAV with word times that passes every check", { skip }, () => {
  const wav = join(dir, "short.wav");
  const said = run("say.ts", "--text", "Hello there. This is a short test of local speech.", "--out", wav);
  assert.equal(said.status, 0, said.err);
  const { audio, sampleRate } = readWav(wav);
  const data = sidecar(wav);
  assert.equal(sampleRate, 24000);
  assert.ok(audio.length / sampleRate > 2 && audio.length / sampleRate < 6);
  assert.deepEqual(data.words.map((w: { w: string }) => w.w), ["Hello", "there.", "This", "is", "a", "short", "test", "of", "local", "speech."]);
  for (let i = 1; i < data.words.length; i++) assert.ok(data.words[i].s >= data.words[i - 1].s && data.words[i].e > data.words[i].s);
  const checked = run("check.ts", wav);
  assert.equal(checked.status, 0, checked.out);
  assert.match(checked.out, /PASS/);
  assert.match(checked.out, /heard all 10 words/);
});

test("pauses are exact and cues carry the start of their word", { skip }, () => {
  const wav = join(dir, "pauses.wav");
  assert.equal(run("say.ts", "--text", "{cue:a}First part. {pause:0.7}{cue:b}Second part here.", "--out", wav).status, 0);
  const data = sidecar(wav);
  assert.equal(data.segments.length, 2);
  assert.ok(Math.abs(data.segments[1].start - data.segments[0].end - 0.7) < 0.001);
  assert.deepEqual(data.cues.map((c: { name: string; t: number }) => [c.name, c.t]), [["a", data.words[0].s], ["b", data.words[2].s]]);
  const checked = run("check.ts", wav);
  assert.equal(checked.status, 0, checked.out);
  assert.match(checked.out, /ok +pauses +1 placed.*0\.70 -> 0\.7/);
});

test("{at:T} marks: passages start on time, and one that cannot fit is reported", { skip }, () => {
  const wav = join(dir, "timeline.wav");
  const said = run("say.ts", "--script", fixture("timeline_demo"), "--out", wav);
  assert.equal(said.status, 0, said.err);
  const rows: { target_s: number; start_s: number; miss_ms: number; fits: boolean }[] = sidecar(wav).fit;
  assert.equal(rows.length, 8);
  for (const row of rows) assert.ok(row.fits && Math.abs(row.miss_ms) <= 2, JSON.stringify(row));
  assert.equal(run("check.ts", wav).status, 0);

  const tight = join(dir, "tight.wav");
  const squeezed = run("say.ts", "--text", "{at:0.2}This sentence is far too long to fit into the tiny window before the next mark arrives. {at:1.5}Next.", "--out", tight);
  assert.equal(squeezed.status, 0);
  assert.match(squeezed.out, /DOES NOT FIT/);
  // with a persona, the silences between marks are the video's: pace and pauses are left out of the score
  const timed = join(dir, "timed-persona.wav");
  assert.equal(run("say.ts", "--script", fixture("timeline_demo"), "--persona", "confident-presenter", "--out", timed).status, 0);
  const scored = run("check.ts", timed).out;
  assert.match(scored, /pace and pauses are not scored/);
  assert.doesNotMatch(scored, /(ok  |MISS) pace /);
  const checked = run("check.ts", tight);
  assert.equal(checked.status, 1, checked.out);
  assert.match(checked.out, /WARN timeline/);
});

test("check notices different words, and a sidecar that does not belong to the audio", { skip }, () => {
  const wav = join(dir, "sentences.wav");
  const text = "The train leaves at nine. Tickets are sold at the gate. Please keep them with you. Thank you for travelling.";
  assert.equal(run("say.ts", "--text", text, "--split-sentences", "--gap", "0.4", "--out", wav).status, 0);
  assert.equal(run("check.ts", wav).status, 0);

  const wrong = run("check.ts", wav, "--text", text.replace("nine", "seven").replace(" Thank you for travelling.", ""));
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.out, /"seven\.?" heard as "(nine|9)\.?"/);
  assert.match(wrong.out, /extra "Thank you for travel/);
  assert.match(wrong.out, /--   heard +The train leaves at/);

  const shifted = join(dir, "shifted.wav");
  const { audio, sampleRate } = readWav(wav);
  writeWav(shifted, concat([silence(0.4, sampleRate), audio]), sampleRate);
  writeFileSync(shifted.replace(/\.wav$/, ".json"), readFileSync(wav.replace(/\.wav$/, ".json")));
  const stale = run("check.ts", shifted, "--no-recognise");
  assert.equal(stale.status, 1, stale.out);
  assert.match(stale.out, /WARN word times/);
});

test("every persona preset meets its own targets on a script of its kind", { skip }, () => {
  const kind: Record<string, string> = { "excited-explainer": "tech_overview_directed", "confident-presenter": "product_intro_directed", "calm-narrator": "calm_narrator", "warm-storyteller": "bedtime_story", "brisk-announcer": "service_update" };
  for (const [name, preset] of Object.entries(PERSONAS)) {
    const wav = join(dir, `${name}.wav`);
    assert.equal(run("say.ts", "--script", kind[preset.targets] ? fixture(kind[preset.targets]) : fileURLToPath(new URL(`../examples/${name}.txt`, import.meta.url)), "--persona", name, "--out", wav).status, 0, name);
    const report = join(dir, `${name}.report.json`);
    const checked = run("check.ts", wav, "--json", report);
    const { targets, status, wer } = JSON.parse(readFileSync(report, "utf8"));
    assert.equal(targets.met, targets.of, `${name}: ${checked.out}`);
    assert.notEqual(status, "fail", `${name}: ${checked.out}`);
    assert.ok(wer <= 0.03, `${name}: ${checked.out}`);
  }
});

test("tune finds settings for targets given as numbers, and the clip remembers them", { skip }, () => {
  const wav = join(dir, "tuned.wav");
  const text = "The fog came in before dawn. We could not see the bow from the wheel. So we waited, and we listened.";
  const tuned = run("tune.ts", "--targets", "pace=165..190,range>=12", "--voice", "am_michael", "--rounds", "4", "--text", text, "--out", wav);
  assert.equal(tuned.status, 0, tuned.out + tuned.err);
  assert.match(tuned.out, /2 of 2 met/);
  assert.match(tuned.out, /this voice on any script: node .*say\.ts --persona .*tuned\.json/);
  assert.equal(sidecar(wav).targets, "pace=165..190,range>=12");
  assert.match(run("check.ts", wav).out, /targets for pace=165\.\.190,range>=12: 2 of 2 met/);
  // the tuned clip's .json is a persona: another script gets the same voice, pacing and targets
  const again = join(dir, "again.wav");
  assert.equal(run("say.ts", "--persona", wav.replace(/\.wav$/, ".json"), "--text", "The tide turned at noon. We raised the anchor and went.", "--out", again).status, 0);
  for (const key of ["voice", "speed", "gap", "split_sentences", "targets"]) assert.deepEqual(sidecar(again)[key], sidecar(wav)[key], key);
  // a pace the slider cannot reach alone is met by slowing the speaking rate as well
  const slow = run("tune.ts", "--targets", "pace=95..125", "--voice", "bm_george", "--rounds", "5", "--text", text, "--out", join(dir, "slow.wav"));
  assert.equal(slow.status, 0, slow.out + slow.err);
  assert.ok(sidecar(join(dir, "slow.wav")).speed < 1, slow.out);
  const auto = run("tune.ts", "--targets", "calm-narrator", "--gender", "f", "--rounds", "0", "--text", text, "--out", join(dir, "auto.wav"));
  assert.match(auto.out, /closest voices before tuning/);
});

/** Silences of 0.5 s or more that follow a word without punctuation: pauses in the middle of a phrase. */
const brokenPhrases = (words: { w: string; s: number; e: number }[], boundaries: number[] = []) =>
  words.slice(0, -1).filter((word, i) => /[\p{L}\p{N}]$/u.test(word.w) && !boundaries.includes(i) && words[i + 1].s - word.e >= 0.5).map((word) => word.w);

test("a script of several paragraphs, longer than one model call, is spoken whole and never pauses inside a phrase", { skip }, () => {
  const wav = join(dir, "long.wav");
  const paragraphs = ["tech_overview", "product_intro", "calm_narrator", "bedtime_story", "service_update"].map((name) => readFileSync(fixture(name), "utf8").trim());
  const text = paragraphs.join("\n\n");
  const script = join(dir, "long.txt");
  writeFileSync(script, text);
  assert.equal(run("say.ts", "--script", script, "--out", wav).status, 0);
  const data = sidecar(wav);
  assert.equal(data.words.length, text.split(/\s+/).length);
  assert.ok(data.duration_s > 60, `${data.duration_s} s`);
  assert.deepEqual(data.notes, []);
  assert.deepEqual(brokenPhrases(data.words), []);
  // every paragraph is a segment, and the silence between two of them is the paragraph gap
  assert.deepEqual(data.segments.map((s: { n_words: number }) => s.n_words), paragraphs.map((p) => p.split(/\s+/).length));
  assert.ok(data.paragraph_gap >= 0.7 && data.paragraph_gap <= 2, `${data.paragraph_gap}`);
  for (const [i, segment] of data.segments.slice(1).entries()) assert.ok(Math.abs(segment.start - data.segments[i].end - data.paragraph_gap) < 0.002, `gap ${i}`);
  const report = join(dir, "long.report.json");
  run("check.ts", wav, "--json", report);
  const { wer, status, checks } = JSON.parse(readFileSync(report, "utf8"));
  assert.ok(wer <= 0.02 && status !== "fail", `WER ${wer}, ${status}`);
  assert.equal(checks.find((c: { name: string }) => c.name === "phrasing").status, "pass");
});

test("a list without bullets: every line is a sentence with a sentence's pause after it, whatever paragraph gap is asked for", { skip }, () => {
  const wav = join(dir, "list.wav");
  const script = join(dir, "list.txt");
  writeFileSync(script, "Tonight we present three awards.\n\nGolden Boot: Jaden Okafor, 19 goals\nGolden Glove: Kaitlin Brzezinski\nCoach of the Year: Shanae Lindqvist\n\nThank you for a wonderful season.\n");
  const gaps = (data: { segments: { start: number; end: number }[] }) => data.segments.slice(1).map((segment, i) => +(segment.start - data.segments[i].end).toFixed(2));
  assert.equal(run("say.ts", "--script", script, "--out", wav).status, 0);
  const own = sidecar(wav);
  assert.deepEqual(own.segments.map((s: { n_words: number }) => s.n_words), [5, 6, 4, 6, 6]);
  assert.deepEqual(own.sentence_ends, [4, 10, 14, 20, 26]);
  const [, line] = gaps(own);
  assert.ok(line >= 0.3 && line < own.paragraph_gap, `${line} s after a line, ${own.paragraph_gap} s after a paragraph`);
  assert.deepEqual(gaps(own), [own.paragraph_gap, line, line, own.paragraph_gap]);
  assert.equal(run("say.ts", "--script", script, "--paragraph-gap", "2", "--out", wav).status, 0);
  assert.deepEqual(gaps(sidecar(wav)), [2, line, line, 2]);
  const srt = run("captions.ts", wav, "--format", "srt").out.split("\n").filter((row) => /[a-z]/.test(row));
  assert.deepEqual(srt, ["Tonight we present three awards.", "Golden Boot: Jaden Okafor, 19 goals", "Golden Glove: Kaitlin Brzezinski", "Coach of the Year: Shanae Lindqvist", "Thank you for a wonderful season."]);
});

test("a sentence too long for one call is cut at a comma and the clip says so; one piece of text without marks still comes out whole", { skip }, () => {
  const clause = ["when the ferry finally left the harbour that morning", "an hour late and with a list to starboard that nobody on board mentioned", "the passengers pressed against the rail to watch the town slide away behind them", "the church tower first and then the cranes of the container port", "then the long grey breakwater with its small red light", "and after that nothing at all but water and gulls and the flat white sky"];
  const sentence = `${[...clause, ...clause].join(", ")}.`;
  const wav = join(dir, "sentence.wav");
  const said = run("say.ts", "--text", sentence, "--out", wav);
  assert.equal(said.status, 0);
  assert.match(said.out, /note: a sentence longer than the model takes in one call .* was cut after ".+," \(at a comma\)/);
  const data = sidecar(wav);
  assert.equal(data.words.length, sentence.split(" ").length);
  assert.deepEqual(brokenPhrases(data.words), []);

  const words = Array.from({ length: 130 }, (_, i) => ["seven", "green", "bottles", "standing", "on", "the", "wall"][i % 7]).join(" ");
  const bare = run("say.ts", "--text", words, "--out", join(dir, "bare.wav"));
  assert.equal(bare.status, 0);
  assert.match(bare.out, /\(no punctuation there\)/);
  assert.equal(sidecar(join(dir, "bare.wav")).words.length, 130);
});

test("a voice that pauses after every sentence pauses there and nowhere else; captions break there too", { skip }, () => {
  // full stops that end nothing: titles, a date, a link's text, a time before a day; and a quotation before "said"
  const text = 'She met Dr. Lee and Mr. Hart at St. Mary\'s on [Dec. 2](=December second). Doors open at 9 a.m. Monday. "Who is there?" said a voice. We close at 7 p.m. Admission is free.';
  const sentences = ["She met Dr. Lee and Mr. Hart at St. Mary's on Dec. 2.", "Doors open at 9 a.m. Monday.", '"Who is there?" said a voice.', "We close at 7 p.m.", "Admission is free."];
  const wav = join(dir, "sentences.wav");
  assert.equal(run("say.ts", "--text", text, "--persona", "warm-storyteller", "--out", wav).status, 0);
  const data = sidecar(wav);
  const words: { w: string; s: number; e: number }[] = data.words;
  // every sentence is a segment, and the long silences are the ones placed between them
  const segments: { first_word: number; n_words: number }[] = data.segments;
  assert.deepEqual(segments.map((s) => words.slice(s.first_word, s.first_word + s.n_words).map((word) => word.w).join(" ")), sentences);
  const long = words.slice(0, -1).flatMap((word, i) => (words[i + 1].s - word.e >= 0.6 ? [i + 1] : []));
  assert.deepEqual(long, segments.slice(1).map((s) => s.first_word));
  const checked = run("check.ts", wav);
  assert.match(checked.out, /ok +pauses +4 placed/);
  assert.match(checked.out, /ok +phrasing/);
  const captions = run("captions.ts", wav, "--format", "srt", "--chars", "80").out.split("\n").filter((line) => /[a-z]/i.test(line));
  assert.deepEqual(captions, [...sentences.slice(0, 2), '"Who is there?"', "said a voice.", ...sentences.slice(3)]);
  // a short caption does not end on a bare number, a title or a word that leads on: "at 9 a.m." and "Dr. Lee" stay together
  const narrow = run("captions.ts", wav, "--format", "srt", "--chars", "20").out.split("\n");
  for (const line of ["She met Dr. Lee", "and Mr. Hart", "Doors open", "at 9 a.m. Monday."]) assert.ok(narrow.includes(line), narrow.join(" | "));

  // a pause put where no sentence ends is reported: here a clip whose data says the second sentence starts a word late
  const moved = join(dir, "moved.wav");
  writeWav(moved, readWav(wav).audio, 24000);
  const first: number = data.segments[1].first_word;
  const shifted = words.map((word, i) => (i === first ? { ...word, s: words[i - 1].e + 0.02, e: words[i - 1].e + 0.1 } : word));
  writeFileSync(moved.replace(/\.wav$/, ".json"), JSON.stringify({ ...data, words: shifted }));
  assert.match(run("check.ts", moved, "--no-recognise").out, /WARN phrasing +silence where the script has no punctuation: \d\.\d+ s after "Doors"/);
});

test("a pronunciation link of several words keeps its neighbours in one synthesis call", { skip }, () => {
  const wav = join(dir, "link.wav");
  assert.equal(run("say.ts", "--text", "Welcome to [New York](/nˈu jˈɔɹk/) today. {pause:0.5} {cue:next}Then on by train.", "--out", wav).status, 0);
  const data = sidecar(wav);
  assert.deepEqual(data.notes, []);
  assert.deepEqual(data.words.map((w: { w: string }) => w.w), ["Welcome", "to", "New York", "today.", "Then", "on", "by", "train."]);
  assert.equal(data.cues[0].word, 4);
});

test("a word is read from the whole script, however the audio is made: the listing and the clip agree", { skip }, () => {
  // "has read" is the past; "read every one." alone is the present. The pause makes two segments, and the model
  // leaves no silence between them, so each is spoken in a call of its own.
  const text = "She has {pause:0.4}read every one.";
  const listed = (source: string) => /^read\s+\/([^/]+)\//m.exec(run("say.ts", "--text", source, "--phonemes").out)?.[1];
  assert.equal(listed("read every one."), "ɹˈid");
  assert.equal(listed(text), "ɹˈɛd");
  const wav = join(dir, "read.wav");
  assert.equal(run("say.ts", "--text", text, "--out", wav).status, 0);
  const data = sidecar(wav);
  assert.deepEqual(data.chosen_readings.map((c: { word: string; phonemes: string }) => [c.word, c.phonemes]), [["read", "ɹˈɛd"]]);
  assert.match(data.phonemes.join(" "), /ɹˈɛd ˈɛvəɹi/);
  // passages placed with {at:T} are parts of one text as well (the second is spoken again, faster, to fit)
  const timed = join(dir, "read-timed.wav");
  assert.equal(run("say.ts", "--text", "{at:0.5}She has {at:1.1}read every one aloud {at:1.6}to the class.", "--out", timed).status, 0);
  assert.deepEqual(sidecar(timed).chosen_readings.map((c: { phonemes: string }) => c.phonemes), ["ɹˈɛd"]);
});

test("script and recognised text are compared by sound, and differences are reported in reading order", { skip }, async () => {
  const { createG2P } = await import("../local-tts/scripts/lib/g2p.ts");
  const { compareText } = await import("../local-tts/scripts/lib/verify.ts");
  const g2p = await createG2P({ dataDir: MODELS });
  const clean = await compareText(g2p, "Twenty-four thousand samples by 9 o'clock, OK? It costs $5 in the harbour.", "24,000 samples by nine o'clock. Okay, it costs five dollars in the harbor.");
  assert.deepEqual([clean.wer, clean.errors], [0, []]);
  const found = await compareText(g2p, "We are building the dashboard. Please keep them with you.", "We are billing the dashboard. Please keep them with you. Thank you for traveling.");
  assert.deepEqual(found.errors, [
    { type: "different", expected: "building", heard: "billing", word: 2 },
    { type: "extra", expected: "", heard: "Thank you for traveling.", word: 10 },
  ]);
  assert.equal(found.wer, 0.5);
  // differences a recogniser cannot settle are not errors: a sound doubled between words, an unstressed vowel in a name
  const names = await compareText(g2p, "Meet HydraLoop. Drink smarter. They lead.", "Meet HydroLoop. Drinks smarter. They led.");
  assert.deepEqual(names.alike, [{ expected: "HydraLoop.", heard: "HydroLoop." }]);
  assert.deepEqual(names.errors, [{ type: "different", expected: "lead.", heard: "led.", word: 5 }]);
  // a year in digits beside a word the recogniser split in two: nothing a listener could tell apart
  const year = await compareText(g2p, "Ships came home since eighteen forty-two. Ahead lies the breakwater.", "Ships came home since 1842. A head lies the breakwater.");
  assert.deepEqual([year.errors, year.alike], [[], []]);
  // a number the recogniser wrote in digits: "and" and "a" are a speaker's choice, another number is an error
  for (const [said, heard] of [["Build four hundred and twelve passed.", "Build 412 passed."], ["It took a hundred and five days.", "It took 105 days."], ["Call two thousand and one.", "Call 2,001."]]) {
    assert.deepEqual((await compareText(g2p, said, heard)).errors, [], `${said} / ${heard}`);
  }
  assert.equal((await compareText(g2p, "Build four hundred and twelve passed.", "Build 420 passed.")).errors.length, 1);
  // a word given in phonemes is compared by those sounds, and what the recogniser wrote for it is kept as evidence
  const forced = await compareText(g2p, "Welcome to [Nguyen](/wˈɪn/) Analytics.", "Welcome to Wynn Analytics.");
  assert.deepEqual([forced.errors, forced.forced], [[], [{ expected: "Nguyen", heard: "Wynn" }]]);
  assert.deepEqual((await compareText(g2p, "One two three four.", "One four.")).errors, [{ type: "missing", expected: "two three", heard: "", word: 1 }]);
});

test("LOCAL_TTS_HOME can be relative to the caller's working directory", { skip }, () => {
  const said = spawnSync(process.execPath, [join(scripts, "say.ts"), "--text", "Hello.", "--phonemes"], {
    cwd: dir, env: { ...process.env, LOCAL_TTS_HOME: relative(realpathSync(dir), HOME) }, encoding: "utf8",
  });
  assert.equal(said.status, 0, said.stderr);
  assert.match(said.stdout, /^Hello +\//);
});

test("phonemes: a slow pipe receives the whole listing", { skip }, async () => {
  const sentence = "Read the record.";
  const one = run("say.ts", "--text", sentence, "--phonemes");
  assert.equal(one.status, 0, one.err);
  const source = join(dir, "long.txt");
  const count = 2000;
  writeFileSync(source, (sentence + "\n\n").repeat(count));

  const child = spawn(process.execPath, [join(scripts, "say.ts"), "--script", source, "--phonemes"]);
  const closed = once(child, "close");
  let out = "", err = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
  for await (const chunk of child.stdout.setEncoding("utf8")) {
    // Let the pipe fill after the first write, regardless of how long loading the dictionaries took.
    if (!out) await sleep(200);
    out += chunk;
  }
  assert.equal((await closed)[0], 0, err);
  const expected = Array(count).fill(one.out).join("\n");
  assert.equal(out.length, expected.length);
  assert.equal(out, expected);
});

test("phonemes: overrides are used, British voices use British sounds, unknown words are flagged", { skip }, () => {
  const us = run("say.ts", "--text", "The [Kokoro](/kəkˈɔɹO/) harbour, by Novalume and Achterberg.", "--phonemes").out;
  assert.match(us, /Kokoro +\/kəkˈɔɹO\//);
  assert.match(us, /harbour +\/hˈɑɹbəɹ\//);
  assert.match(us, /Novalume .*guessed/);
  assert.match(us, /Achterberg .*second dictionary/);
  assert.match(run("say.ts", "--voice", "bf_emma", "--text", "The harbour.", "--phonemes").out, /harbour +\/hˈɑːbə\//);
  // a blank line where a sentence ends; an abbreviation that ends one is shown with its full stop
  assert.match(run("say.ts", "--text", "We close at 4 p.m. The bus leaves at five.", "--phonemes").out, /\np\.m\. +\/[^/\n]+\/\n\nThe /);
  // a word forced to other sounds is checked against those sounds, not against its spelling
  const wav = join(dir, "names.wav");
  const made = run("say.ts", "--text", "Welcome to [Nguyen](/wˈɪn/) and [Saoirse](/sˈɪɹʃə/) Analytics, where every Kubernetes cluster is monitored around the clock.", "--out", wav);
  assert.equal(made.status, 0, made.out);
  // "Kubernetes" is in the table of terms, so it is not a guess, and a guess in small letters gets no advice about capitals
  assert.doesNotMatch(made.out, /so guessed/);
  assert.match(run("say.ts", "--text", "Welcome to Novalume.", "--out", join(dir, "guess.wav")).out, /so guessed: Novalume\. If one sounds wrong, spell it as \[word\]\(\/phonemes\/\)\.\n/);
  // a word in capitals that no dictionary has: one that can be said is guessed, and listed with the link that spells it;
  // one that cannot is spelled, and listed in case it is a word after all
  const listing = run("say.ts", "--text", "Serve XHTML from the NOVALUME README.", "--phonemes").out;
  assert.match(listing, /XHTML +\/[^/\n]+\/ +spelled out: in no dictionary\n/);
  assert.match(listing, /NOVALUME +\/nˈOvᵊljˌum\/ +guessed: not in the dictionary\n/);
  assert.match(listing, /README +\/ɹˈidmˌi\/\n/);
  const capitals = run("say.ts", "--text", "Serve XHTML from the NOVALUME README.", "--out", join(dir, "capitals.wav"));
  assert.match(capitals.out, /so guessed: NOVALUME\. If one sounds wrong, spell it as \[word\]\(\/phonemes\/\); if one in capitals is said as letters, write them apart: \[NOVALUME\]\(=N O V A L U M E\)\./);
  assert.match(capitals.out, /in capitals and in no dictionary, so spelled letter by letter: XHTML\. If one is said as a word, write how it is said: \[XHTML\]\(=the words\)\./);
  assert.deepEqual(sidecar(join(dir, "capitals.wav")).spelled_words, ["XHTML"]);
  assert.deepEqual(sidecar(join(dir, "capitals.wav")).guessed_words, ["NOVALUME"]);
  // a name that only the second dictionary has is listed with its sounds, for the caller to check
  const named = run("say.ts", "--text", "Ask Ms. Achterberg.", "--out", join(dir, "named.wav"));
  assert.match(named.out, /names from the second dictionary, which has a few in a hundred wrong: Achterberg \/ˈæktəɹbəɹɡ\/\. Check/);
  assert.deepEqual(sidecar(join(dir, "named.wav")).named_words, ["Achterberg /ˈæktəɹbəɹɡ/"]);
  const checked = run("check.ts", wav);
  assert.equal(checked.status, 0, checked.out);
  assert.match(checked.out, /said as a link or a rule gives them, and heard that way: "Nguyen" heard as "/);
  assert.equal(sidecar(wav).text.split(" ")[2], "Nguyen");
});

test("the example in references/api.md runs as written", { skip }, () => {
  const guide = readFileSync(fileURLToPath(new URL("../local-tts/references/api.md", import.meta.url)), "utf8");
  const example = /```ts\n([\s\S]*?)```/.exec(guide)![1].replaceAll("<skill>", join(scripts, ".."));
  const program = join(dir, "example.ts");
  writeFileSync(program, `${example}\nconsole.log(JSON.stringify({ status: report.status, wer: report.wer, met: scored.met, of: scored.of, cue: made.cues[0].name }));\n`);
  const result = spawnSync("node", [program], { encoding: "utf8", cwd: dir });
  assert.equal(result.status, 0, result.stderr);
  const printed = JSON.parse(result.stdout.trim().split("\n").pop()!);
  assert.equal(printed.status, "pass");
  assert.equal(printed.wer, 0);
  assert.equal(printed.of, 4);
  assert.equal(printed.cue, "boat");
  assert.ok(existsSync(join(dir, "out", "harbour.wav")) && existsSync(join(dir, "out", "harbour.json")));
});

test("mistakes in the request exit with status 2 and say what is wrong", { skip }, () => {
  const out = join(dir, "never.wav");
  assert.match(run("say.ts", "--text", "Hi.", "--persona", "pirate", "--out", out).err, /unknown persona "pirate"; choose from: .*excited-explainer/);
  assert.match(run("say.ts", "--text", "Hi.", "--voice", "zz_nobody", "--out", out).err, /unknown voice "zz_nobody"/);
  assert.match(run("say.ts", "--text", "Hi.").err, /--out FILE\.wav is required/);
  assert.match(run("say.ts", "--text", "Hi {loud} there.", "--out", out).err, /unknown directive \{loud\}/);
  assert.match(run("check.ts", join(dir, "short.wav"), "--targets", "tempo=3").err, /cannot read target/);
  assert.match(run("say.ts", "--loud").err, /Unknown option '--loud' \(--help lists the options\)/);
  for (const result of [run("say.ts", "--text", "Hi."), run("say.ts", "--loud"), run("check.ts", join(dir, "missing.wav")), run("captions.ts"), run("tune.ts", "--text", "Hi.", "--out", out)]) assert.equal(result.status, 2);
  for (const script of ["say.ts", "check.ts", "preflight.ts", "captions.ts", "preview.ts", "tune.ts", "setup.ts"]) {
    const help = run(script, "--help");
    assert.equal(help.status, 0);
    assert.match(help.out, new RegExp(`node scripts/${script.replace(".", "\\.")}`), script);
  }
  assert.ok(!existsSync(out));
});

test("the 8-bit model works, even when asked for a single thread", { skip: skip || (existsSync(join(MODELS, "kokoro-v1.0.int8.onnx")) ? false : "8-bit model not installed: run setup.ts --int8") }, () => {
  const wav = join(dir, "int8.wav");
  const said = run("say.ts", "--script", fixture("product_intro"), "--precision", "int8", "--threads", "1", "--out", wav);
  assert.equal(said.status, 0, said.err);
  assert.equal(run("check.ts", wav).status, 0);
});

test("preflight, captions and preview share the same files for a mixed-case WAV extension", { skip }, () => {
  const wav = join(dir, "mixed.WaV");
  const result = run("preflight.ts", "--text", "Good morning, everyone.", "--out", wav);
  assert.ok(existsSync(join(dir, "mixed.check.json")), result.err);
  assert.equal(JSON.parse(readFileSync(join(dir, "mixed.json"), "utf8")).text, "Good morning, everyone.");
  assert.match(run("captions.ts", wav, "--format", "srt").out, /Good morning, everyone\./);
  assert.equal(run("preview.ts", wav).status, 0);
  assert.match(readFileSync(join(dir, "mixed.html"), "utf8"), /<span>Good<\/span>/);
  assert.ok(readWav(wav).audio.length > 0);
});

test("preflight checks only the selected audio, keeps context and reports risks across the full script", { skip }, () => {
  const wav = join(dir, "sample.wav");
  const source = "She has {speed:0.95}read every book. " + "We went to the beach. ".repeat(12)
    + "{at:180}The lead developer is from Novalume. {pause:15}";
  const scan = run("preflight.ts", "--text", source, "--persona", "patient-teacher");
  assert.equal(scan.status, 0, scan.err);
  assert.match(scan.out, /guessed Novalume/);
  assert.match(scan.out, /read .*past.*She has read/);
  assert.ok(!existsSync(wav));
  const checked = run("preflight.ts", "--text", source, "--persona", "patient-teacher", "--out", wav, "--duration", "210", "--threads", "2");
  const data = sidecar(wav);
  const report = JSON.parse(readFileSync(join(dir, "sample.check.json"), "utf8"));
  assert.ok(report.heard && report.signal.duration_s < 20);
  assert.equal(report.signal.duration_s, data.duration_s);
  assert.equal(data.words.length, data.preflight.sample_words);
  assert.ok(data.words.length <= 34 && data.preflight.total_words > 60);
  assert.ok(!data.fit && !data.cues.length);
  assert.match(data.phonemes.join(" "), /ɹˈɛd ˈɛvəɹi/);
  assert.match(checked.out, /guessed Novalume.*sample [\d.]+s/);
  const findings = data.preflight.findings;
  assert.equal(data.words[findings[0].sample_word].w, "Novalume.");
  // The recogniser may transcribe the invented brand differently. Preserve and locate that warning.
  assert.equal(checked.status, report.status === "pass" ? 0 : report.status === "warn" ? 1 : 2);
  for (const error of report.errors) {
    assert.match(error.expected, /Novalume/);
    assert.equal(error.source_word, data.preflight.total_words - 1);
    assert.match(checked.out, /source word 71/);
  }
  const lexicon = join(dir, "fixed.json");
  writeFileSync(lexicon, JSON.stringify({ Novalume: "Nova Loom" }));
  const fixed = run("preflight.ts", "--text", source, "--persona", "patient-teacher", "--out", wav, "--lexicon", lexicon);
  assert.equal(fixed.status, 0, fixed.err + fixed.out);
  assert.match(fixed.out, /Novalume → Nova Loom/);
  assert.doesNotMatch(fixed.out, /guessed Novalume/);
  assert.equal(sidecar(wav).words.at(-1).w, "Novalume.");
});

test("a conversation keeps the cast, timing, custom pronunciations and speaker captions in sync", { skip }, () => {
  const wav = join(dir, "cast.wav");
  const cast = join(dir, "speakers.json");
  const lexicon = join(dir, "names.json");
  writeFileSync(cast, JSON.stringify({ Sam: "curious-host", Ada: { persona: "patient-teacher", speed: 0.96 } }));
  writeFileSync(lexicon, JSON.stringify({ Novalume: "Nova Loom" }));
  const text = "Sam: {at:0.5}Who made it?\nAda: {cue:answer}Novalume made it.\nSam: {pause:0}Thanks.";
  const result = run("say.ts", "--text", text, "--cast", cast, "--lexicon", lexicon, "--gap", "0.65", "--out", wav);
  assert.equal(result.status, 0, result.err);
  const data = sidecar(wav);
  const [a, b, c] = data.segments;
  assert.deepEqual([a.speaker, b.speaker, c.speaker], ["Sam", "Ada", "Sam"]);
  assert.equal(a.voice, c.voice);
  assert.notEqual(a.voice, b.voice);
  assert.ok(a.speed > b.speed);
  assert.ok(Math.abs(b.start - a.end - 0.65) < 0.002);
  assert.equal(c.start, b.end);
  assert.ok(Math.abs(data.words[0].s - 0.5) < 0.002);
  assert.equal(data.cues[1].word, 3);
  assert.equal(data.words[3].w, "Novalume");
  assert.equal(data.text, "Who made it? Novalume made it. Thanks.");
  assert.match(data.spoken, /\[Novalume\]\(=Nova Loom\)/);
  assert.equal(data.script, text);
  const captions = (...options: string[]) => run("captions.ts", wav, "--format", ...options).out;
  assert.match(captions("vtt", "--word-marks"), /<v Ada>Novalume <[\d:.]+>made <[\d:.]+>it\.<\/v>/);
  assert.match(captions("srt"), /Ada: Novalume made it\./);
  assert.doesNotMatch(captions("srt", "--no-speakers"), /Ada|Sam/);
  assert.deepEqual(JSON.parse(captions("json")).words.map((w: { speaker: string }) => w.speaker), ["Sam", "Sam", "Sam", "Ada", "Ada", "Ada", "Sam"]);
  const reuse = run("preflight.ts", "--text", text, "--cast", join(dir, "cast.json"));
  assert.equal(reuse.status, 0, reuse.err);
  assert.match(reuse.out, /guessed Novalume.*Ada/);
  assert.equal(run("preview.ts", wav).status, 0);
  assert.match(readFileSync(join(dir, "cast.html"), "utf8"), /<b>Ada<\/b> <span>Novalume<\/span>/);
});
