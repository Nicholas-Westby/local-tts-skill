// Tests that need no models: markup, audio helpers, loudness, pitch tracking, targets, captions, the preview page.
//   node --test tests/unit.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acousticOnsets, readWav, refineWordEnds, resample, signalStats, trimSilence, writeWav } from "../local-tts/scripts/lib/audio.ts";
import { type Cut, planPieces } from "../local-tts/scripts/lib/kokoro.ts";
import { parse, plainText, splitSentences, splitWords } from "../local-tts/scripts/lib/markup.ts";
import { lufs, master } from "../local-tts/scripts/lib/master.ts";
import { PERSONAS, TARGETS, parseTargets, score, targetSpec } from "../local-tts/scripts/lib/personas.ts";
import { peaksOf, previewPage } from "../local-tts/scripts/lib/preview.ts";
import { measure, percentile, pitchTrack } from "../local-tts/scripts/lib/prosody.ts";
import { writeClip } from "../local-tts/scripts/lib/render.ts";

const SR = 24000;
const scripts = fileURLToPath(new URL("../local-tts/scripts/", import.meta.url));

/** Silence with a harmonic tone (a rough voice) in each [start, end, hz] span. */
function tones(seconds: number, spans: [number, number, number][], level = 0.3): Float32Array {
  const audio = new Float32Array(Math.round(seconds * SR));
  for (const [start, end, hz] of spans) {
    for (let i = Math.round(start * SR); i < Math.round(end * SR); i++) {
      const t = i / SR;
      const edge = Math.min(1, (t - start) / 0.004, (end - t) / 0.004);
      audio[i] = level * edge * (Math.sin(2 * Math.PI * hz * t) + 0.5 * Math.sin(4 * Math.PI * hz * t) + 0.25 * Math.sin(6 * Math.PI * hz * t)) / 1.75;
    }
  }
  return audio;
}

test("markup: directives become segments, pauses, cues and marks", () => {
  const script = parse("{cue:hello}Hello there. {pause:0.5}{at:3}Second {emph}part {cue:end}ends. {speed:1.2}Fast {voice:am_puck}other {break}last. {pause:1}");
  assert.deepEqual(script.segments.map((s) => s.text), ["Hello there.", "Second part ends.", "Fast", "other", "last."]);
  assert.deepEqual(script.segments.map((s) => s.pauseBefore), [0, 0.5, 0, 0, 0]);
  assert.equal(script.segments[1].at, 3);
  assert.deepEqual(script.segments[0].cues, [["hello", 0]]);
  assert.deepEqual(script.segments[1].cues, [["__emph", 1], ["end", 2]]);
  assert.deepEqual([script.segments[2].speed, script.segments[3].speed, script.segments[3].voice], [1.2, 1.2, "am_puck"]);
  assert.equal(script.pauseAfter, 1);
  assert.equal(plainText(script), "Hello there. Second part ends. Fast other last.");
});

// Where the engine would say a sentence ends, for texts without abbreviations: after a word with a closing mark.
const bySentence = (source: string) => {
  const script = parse(source);
  return splitSentences(script, (s, word) => /[.!?]$/.test(splitWords(script.segments[s].text)[word]));
};

test("markup: sentence splitting keeps cues with their words; phoneme links pass through", () => {
  const script = bySentence("One two. {cue:x}Three [New York](/nˈu jˈɔɹk/) five. Six!");
  assert.deepEqual(script.segments.map((s) => s.text), ["One two.", "Three [New York](/nˈu jˈɔɹk/) five.", "Six!"]);
  assert.deepEqual(script.segments[1].cues, [["x", 0]]);
  // the caller decides where a sentence ends: a full stop inside a link or after "Dr." is not asked about twice
  const kept = splitSentences(parse("See Dr. Lee on [Dec. 2](=December second). {cue:y}Then rest."), (_, word) => word === 4);
  assert.deepEqual(kept.segments.map((s) => [s.text, s.cues]), [["See Dr. Lee on [Dec. 2](=December second).", []], ["Then rest.", [["y", 0]]]]);
});

test("markup: a link of several words is one word, so cues after it stay on their words", () => {
  assert.deepEqual(splitWords("Welcome to [New York](/nˈu jˈɔɹk/) today."), ["Welcome", "to", "[New York](/nˈu jˈɔɹk/)", "today."]);
  assert.deepEqual(parse("Welcome to [New York](/nˈu jˈɔɹk/) {cue:x}today.").segments[0].cues, [["x", 3]]);
});

test("markup: a blank line ends a paragraph; headings and list items stand alone; wrapped lines are joined", () => {
  const shape = (source: string, split = false) => (split ? bySentence(source) : parse(source)).segments.map((s) => [s.text, s.ends ?? "", s.pauseBefore]);
  assert.deepEqual(shape("First paragraph, wrapped\nover two lines.\n\n\nSecond one."), [["First paragraph, wrapped over two lines.", "paragraph", 0], ["Second one.", "", 0]]);
  // a short line without punctuation before a capital is a heading; a line before a list item ends there; each is a segment
  assert.deepEqual(shape("Getting started\nOpen the app. Then sign\nin with your name\nand password.\n- one thing\n- another\n1. first\n2. second"),
    [["Getting started", "line", 0], ["Open the app. Then sign in with your name and password.", "line", 0], ["one thing", "line", 0], ["another", "line", 0], ["1. first", "line", 0], ["2. second", "", 0]]);
  // a wrapped paragraph whose lines happen to start like list items stays one paragraph
  assert.deepEqual(shape("He said that all of it was perfectly fine\n- or so he thought at the time. It took until\n12. Then he left."), [["He said that all of it was perfectly fine - or so he thought at the time. It took until 12. Then he left.", "", 0]]);
  // a list without bullets: most lines stop where the next word still had room, so each is a line of its own, the widest too;
  // a link is as long as the word it shows
  const awards = "Golden Boot: Jaden Okafor, 19 goals\nGolden Glove: Kaitlin Brzezinski\nTeam Spirit: Saniyah Morales and Mya Castellanos\nCoach of the Year: Shanae Lindqvist";
  const lines = (text: string) => text.split("\n").map((line, i, all) => [line, i < all.length - 1 ? "line" : "", 0]);
  assert.deepEqual(shape(awards), lines(awards));
  const linked = awards.replace("Okafor", "[Okafor](/Okˈɑfɔɹ/)").replace("Saniyah", "[Saniyah](/sɑnˈIə/)").replace("Lindqvist", "[Lindqvist](/lˈɪndkwɪst/)");
  assert.deepEqual(shape(linked), lines(linked));
  // in a list a line may end with a full stop ("a.m." would not end the sentence); lines that end with a comma are one sentence
  const day = "Doors open at 8:30 a.m.\nSorting starts at 9\nFamilies arrive from 11 a.m. to 1 p.m.\nCleanup takes about 20 minutes";
  assert.deepEqual(shape(day), lines(day));
  assert.deepEqual(shape("When the tide goes out,\nthe sand keeps the shape of the water,\nand the gulls come down to read it."), [["When the tide goes out, the sand keeps the shape of the water, and the gulls come down to read it.", "", 0]]);
  // a directive between two lines keeps the line's end
  assert.deepEqual(shape("Title{break}\nBody here."), [["Title", "line", 0], ["Body here.", "", 0]]);
  // lines wrapped at a width are full, and stay one paragraph where a line starts with a name
  const wrapped = "We are pleased to welcome you to the annual meeting of the\nRiverbend Historical Society, which this year will be held in\nMarch at the town hall.";
  assert.deepEqual(shape(wrapped), [[wrapped.replaceAll("\n", " "), "", 0]]);
  // an explicit pause at a paragraph break is the pause that counts
  assert.deepEqual(shape("One.\n\n{pause:2}\n\nTwo."), [["One.", "paragraph", 0], ["Two.", "", 2]]);
  assert.deepEqual(shape("Title\n\nBody here. More.", true), [["Title", "paragraph", 0], ["Body here.", "", 0], ["More.", "", 0]]);
  assert.deepEqual(shape("Step 1\nOpen it. Close it.", true), [["Step 1", "line", 0], ["Open it.", "", 0], ["Close it.", "", 0]]);
  assert.equal(plainText(parse("Title\nBody here.\n\nMore.")), "Title Body here. More.");
});

test("long texts are cut at paragraph and sentence ends, and inside a sentence only when it is too long", () => {
  // 30 words of 10 tokens (9 sounds and a space); a call takes 100
  const plan = (cuts: Record<number, Cut>) => planPieces(Array(30).fill(10), Array.from({ length: 30 }, (_, i) => cuts[i] ?? "word"), Array(30).fill(true), 100);
  assert.deepEqual(plan({ 4: "sentence", 9: "paragraph", 14: "sentence", 19: "sentence", 24: "comma" }), [10, 20, 30]);
  assert.deepEqual(plan({ 4: "sentence", 12: "sentence", 17: "comma", 22: "sentence" }), [5, 13, 23, 30], "a sentence end is taken even where it makes one more call");
  assert.deepEqual(plan({ 9: "comma", 17: "clause", 25: "comma" }), [10, 18, 26, 30], "no sentence end: the clause mark and the commas");
  assert.deepEqual(plan({ 14: "comma", 22: "clause" }), [10, 15, 23, 30], "one cut between words where nothing else fits, the rest at marks");
  assert.deepEqual(planPieces([10, 10, 10], ["word", "word", "word"], [true, true, false], 100), [3], "a text that fits is one piece");
  const none = plan({});
  assert.ok(none.length === 3 && none.every((end, k) => end - (none[k - 1] ?? 0) <= 10), `${none}`);
});

test("markup: mistakes are reported", () => {
  assert.throws(() => parse("Hello {pause} there"), /\{pause:\} needs a number/);
  assert.throws(() => parse("Hello {cue} there"), /needs a name/);
  assert.throws(() => parse("Hello {shout:1} there"), /unknown directive \{shout:1\}/);
});

test("audio: WAV round trip, trimming, resampling", () => {
  const audio = tones(1, [[0.2, 0.7, 200]]);
  const path = join(mkdtempSync(join(tmpdir(), "unit-")), "a.wav");
  writeWav(path, audio, SR);
  const back = readWav(path);
  assert.equal(back.sampleRate, SR);
  assert.equal(back.audio.length, audio.length);
  assert.ok(audio.every((v, i) => Math.abs(v - back.audio[i]) < 1 / 16000));
  const trimmed = trimSilence(audio, SR);
  assert.ok(Math.abs(trimmed.cut / SR - 0.185) < 0.006, `cut ${trimmed.cut / SR}`);
  assert.ok(Math.abs(trimmed.audio.length / SR - 0.53) < 0.012);
  assert.equal(resample(audio, SR, 16000).length, 16000);
  const stats = signalStats(audio, SR);
  assert.equal(stats.clipped_samples, 0);
  assert.ok(Math.abs(stats.leading_silence_s - 0.2) <= 0.01 && Math.abs(stats.trailing_silence_s - 0.3) <= 0.02);
});

test("audio: onsets after silence are found; a short click and a word inside speech are not onsets", () => {
  // speech from 0.20 s, a 30 ms click at 1.50 s, speech again from 2.00 s
  const audio = tones(3, [[0.2, 1.0, 180], [1.5, 1.53, 180], [2.0, 2.8, 180]]);
  const words = [{ w: "one", s: 0.26, e: 0.6 }, { w: "two", s: 0.6, e: 1.0 }, { w: "three", s: 2.05, e: 2.8 }];
  const onsets = acousticOnsets(audio, SR, words);
  assert.ok(Math.abs(onsets[0]! - 0.2) <= 0.006, `first onset ${onsets[0]}`);
  assert.equal(onsets[1], undefined);
  assert.ok(Math.abs(onsets[2]! - 2.0) <= 0.006, `third onset ${onsets[2]}`);
  const refined = refineWordEnds(audio, SR, [{ w: "two", s: 0.6, e: 1.45 }]);
  assert.ok(Math.abs(refined[0].e - 1.0) <= 0.011, `end ${refined[0].e}`);
  assert.deepEqual(refineWordEnds(audio, SR, refined), refined);
});

test("loudness: a full-scale 997 Hz sine reads -3.0 LUFS; mastering lands on the target under the ceiling", () => {
  const sine = Float32Array.from({ length: SR * 3 }, (_, i) => Math.sin((2 * Math.PI * 997 * i) / SR));
  assert.ok(Math.abs(lufs(sine, SR)! + 3.01) < 0.1, `sine ${lufs(sine, SR)}`);
  assert.equal(lufs(sine.subarray(0, 1000), SR), null);
  const speechLike = tones(6, [[0.3, 1.4, 140], [1.8, 3.1, 170], [3.6, 5.5, 120]], 0.05);
  const { audio, report } = master(speechLike, SR);
  assert.ok(Math.abs(lufs(audio, SR)! + 16) < 0.3, `mastered to ${lufs(audio, SR)}`);
  assert.ok(report.peak_out_dbfs <= -0.99);
  assert.equal(audio.length, speechLike.length);
});

test("pitch: a steady tone and a glide are tracked; delivery numbers follow", () => {
  const steady = tones(1.5, [[0.1, 1.4, 150]]);
  const track = pitchTrack(steady, SR);
  const voiced = Array.from(track.f0).filter((f) => f > 0);
  assert.ok(voiced.length > 100);
  assert.ok(Math.abs(percentile(voiced, 50) - 150) < 0.5, `median ${percentile(voiced, 50)}`);
  // a glide from 200 Hz down to 100 Hz is one octave: about 10.8 semitones between the 5th and 95th percentile
  const glide = new Float32Array(SR * 2);
  for (let i = 0, phase = 0; i < glide.length; i++) {
    phase += (2 * Math.PI * 200 * 2 ** (-i / glide.length)) / SR;
    glide[i] = 0.3 * (Math.sin(phase) + 0.5 * Math.sin(2 * phase));
  }
  const delivery = measure(glide, SR, [{ w: "Falling.", s: 0.05, e: 1.95 }]);
  assert.ok(Math.abs(delivery.f0_range_st! - 10.8) < 0.5, `range ${delivery.f0_range_st}`);
  assert.ok(delivery.final_fall_st! < -4, `fall ${delivery.final_fall_st}`);
  assert.ok(Math.abs(delivery.words_per_min! - 60 / 1.9) < 0.5);
});

test("targets: specs parse, score and print; every preset names real targets", () => {
  const set = parseTargets("pace=150..175,range>=12,fall<=-2");
  assert.deepEqual(set.targets.map((t) => [t.key, t.lo, t.hi]), [["words_per_min", 150, 175], ["f0_range_st", 12, null], ["final_fall_st", null, -2]]);
  assert.equal(targetSpec(set), "pace=150..175,range>=12,fall<=-2");
  const scored = score({ words_per_min: 160, f0_range_st: 11, final_fall_st: -2.5 }, set);
  assert.deepEqual([scored.met, scored.of, scored.rows.map((r) => r.met)], [2, 3, [true, false, true]]);
  assert.throws(() => parseTargets("speed=3"), /cannot read target/);
  for (const [name, preset] of Object.entries(PERSONAS)) assert.ok(TARGETS[preset.targets], name);
  for (const set of Object.values(TARGETS)) assert.deepEqual(parseTargets(targetSpec(set)).targets.map((t) => [t.key, t.lo, t.hi]), set.targets.map((t) => [t.key, t.lo, t.hi]));
});

test("writeClip keeps the WAV and its metadata separate and rejects a bad path before writing", () => {
  const dir = mkdtempSync(join(tmpdir(), "unit-"));
  const made = {
    audio: tones(1, [[0.1, 0.7, 150]]), words: [{ w: "Hi.", s: 0.1, e: 0.7 }], text: "Hi.", spoken: "Hi.",
    cues: [], segments: [], phonemes: [], guessedWords: [], namedWords: [], spelledWords: [], chosenWords: [],
    notes: [], paragraphGap: 0, sentenceEnds: [0], emphasized: [], synthSeconds: 0,
  };
  const save = (path: string) => writeClip(path, made, made.text, { voice: "af_heart" });
  const wav = join(dir, "clip.WAV");
  const json = join(dir, "clip.json");
  assert.equal(save(wav), json);
  assert.equal(readWav(wav).audio.length, made.audio.length);
  const contents = readFileSync(json, "utf8");
  assert.deepEqual(JSON.parse(contents).words, made.words);
  assert.throws(() => save(json), /\.wav/);
  assert.equal(readFileSync(json, "utf8"), contents);
});

test("captions: cue sheet, WebVTT, SubRip, CSV and JSON from a sidecar", () => {
  const dir = mkdtempSync(join(tmpdir(), "unit-"));
  const words = [{ w: "Meet", s: 0.105, e: 0.38 }, { w: "Sundial.", s: 0.43, e: 0.93 }, { w: "Available", s: 1.5, e: 2.0 }, { w: "now.", s: 2.0, e: 2.4 }];
  writeFileSync(join(dir, "clip.json"), JSON.stringify({ words, cues: [{ name: "logo", word: 1, t: 0.43 }, { name: "at 1.5s", word: 2, t: 1.5, target: 1.5 }] }));
  const run = (...args: string[]) => execFileSync("node", [join(scripts, "captions.ts"), join(dir, "clip.wav"), ...args], { encoding: "utf8" });
  assert.match(run(), /   0\.430 s  00:00:00:13  frame    13  logo +Sundial\.\n   1\.500 s  00:00:01:15  frame    45  at 1\.5s +Available   target 1\.5 s \(\+0 ms\)/);
  assert.equal(run("--format", "vtt"), "WEBVTT\n\n00:00:00.105 --> 00:00:00.930\nMeet Sundial.\n\n00:00:01.500 --> 00:00:02.400\nAvailable now.\n\n");
  assert.equal(run("--format", "vtt", "--word-marks"), "WEBVTT\n\n00:00:00.105 --> 00:00:00.930\nMeet <00:00:00.430>Sundial.\n\n00:00:01.500 --> 00:00:02.400\nAvailable <00:00:02.000>now.\n\n");
  assert.equal(run("--find", "sundial", "--fps", "24").split("\n")[0], "   0.430 s  00:00:00:10  frame    10  Sundial.   (ends 0.930 s)");
  assert.equal(run("--find", "Available now").split("\n")[0], "   1.500 s  00:00:01:15  frame    45  Available now.   (ends 2.400 s)");
  assert.equal(run("--format", "srt"), "1\n00:00:00,105 --> 00:00:00,930\nMeet Sundial.\n\n2\n00:00:01,500 --> 00:00:02,400\nAvailable now.\n\n");
  assert.equal(run("--format", "csv", "--fps", "25").split("\n")[1], "logo,Sundial.,0.43,00:00:00:11,11,");
  assert.deepEqual(JSON.parse(run("--format", "json")).words[1], { word: "Sundial.", start: 0.43, end: 0.93 });
  // a long sentence is divided at its commas into lines of even length
  const long = "It tracks every sip, glows gently to remind you, and syncs with the app on your phone.".split(" ").map((w, i) => ({ w, s: i, e: i + 0.5 }));
  writeFileSync(join(dir, "long.json"), JSON.stringify({ words: long, cues: [] }));
  const srt = execFileSync("node", [join(scripts, "captions.ts"), join(dir, "long.wav"), "--format", "srt"], { encoding: "utf8" });
  assert.deepEqual(srt.split("\n").filter((line) => /[a-z]/.test(line)), ["It tracks every sip,", "glows gently to remind you,", "and syncs with the app on your phone."]);
  assert.equal(execFileSync("node", [join(scripts, "captions.ts"), join(dir, "long.wav"), "--format", "srt", "--chars", "90"], { encoding: "utf8" }).split("\n")[2], long.map((w) => w.w).join(" "));
  // words that belong together stay on one line (a name, a title, a number and its unit, "the" and its noun),
  // on one line more than the fewest where that is what it takes
  const together = (text: string) => {
    const spoken = text.split(" ").map((w, i) => ({ w, s: i, e: i + 0.5 }));
    writeFileSync(join(dir, "bound.json"), JSON.stringify({ words: spoken, sentence_ends: [spoken.length - 1] }));
    return execFileSync("node", [join(scripts, "captions.ts"), join(dir, "bound.wav"), "--format", "srt"], { encoding: "utf8" }).split("\n").filter((line) => /[a-z]/.test(line));
  };
  assert.deepEqual(together("The nearest tram stop is St. Andrew Square, about 2.5 km away, and a day ticket costs £5."), ["The nearest tram stop", "is St. Andrew Square, about 2.5 km away,", "and a day ticket costs £5."]);
  // a line does not end on a word like "every" or "has" either, and "it'll be" and "it was" stay whole
  assert.deepEqual(together("Devonte and Anh count them first, and they record every case on the clipboard."), ["Devonte and Anh count them first,", "and they record every case", "on the clipboard."]);
  assert.deepEqual(together("Mrs. Oyelaran has run this floor since 2009, and she has read every label in the building."), ["Mrs. Oyelaran has run this floor", "since 2009, and she has read", "every label in the building."]);
  assert.deepEqual(together("But with some hard work, it'll be the pride of the valley in no time."), ["But with some hard work,", "it'll be the pride", "of the valley in no time."]);
  assert.deepEqual(together("She has worked here since 2009 and she knows everyone."), ["She has worked here", "since 2009 and she knows everyone."]);
  assert.deepEqual(together("And with me is Dr. Niamh Achterberg from the Mainz team."), ["And with me is Dr. Niamh Achterberg", "from the Mainz team."]);
  assert.deepEqual(together("One more thing: click Refresh on the intranet page to see the live rota, and please read the fire notice before you close it."),
    ["One more thing: click Refresh", "on the intranet page to see the live rota,", "and please read the fire", "notice before you close it."]);
  // a break is drawn to where a clause starts, most of all after a comma, and to what is said of the subject
  assert.deepEqual(together("I have read the weather warnings so that you don't have to read them."), ["I have read the weather warnings", "so that you don't have to read them."]);
  assert.deepEqual(together("We start at the Lion Bridge, built in 1773, and follow the River Aln to Lesbury."), ["We start at the Lion Bridge,", "built in 1773,", "and follow the River Aln to Lesbury."]);
  assert.deepEqual(together("The biggest factor is your payment history."), ["The biggest factor", "is your payment history."]);
  assert.deepEqual(together("Don't let another year go by hiding your smile."), ["Don't let another year", "go by hiding your smile."]);
  // a heading and list items have no full stop: a caption starts where say.ts began a sentence
  const listed = "Before a storm the nets the gauge Then we wait.".split(" ").map((w, i) => ({ w, s: i, e: i + 0.5 }));
  writeFileSync(join(dir, "list.json"), JSON.stringify({ words: listed, segments: [0, 3, 5, 7].map((first_word) => ({ first_word })) }));
  const list = execFileSync("node", [join(scripts, "captions.ts"), join(dir, "list.wav"), "--format", "srt"], { encoding: "utf8" });
  assert.deepEqual(list.split("\n").filter((line) => /[a-z]/.test(line)), ["Before a storm", "the nets", "the gauge", "Then we wait."]);
  // a {break} inside a sentence (a short pause) does not start a caption; a pause of 0.7 s or more does
  const award = "Golden Boot: Jaden Okafor, 19 goals. Golden Glove: Kaitlin Brzezinski.".split(" ").map((w, i) => ({ w, s: i + (i >= 8 ? 1 : 0), e: i + 0.5 + (i >= 8 ? 1 : 0) }));
  writeFileSync(join(dir, "award.json"), JSON.stringify({ words: award, segments: [0, 2, 6, 8].map((first_word) => ({ first_word })), sentence_ends: [5, 9] }));
  const awards = execFileSync("node", [join(scripts, "captions.ts"), join(dir, "award.wav"), "--format", "srt"], { encoding: "utf8" });
  assert.deepEqual(awards.split("\n").filter((line) => /[a-z]/.test(line)), ["Golden Boot: Jaden Okafor, 19 goals.", "Golden Glove:", "Kaitlin Brzezinski."]);
});

test("preview page: one card per clip, text escaped, data embedded", () => {
  const audio = tones(1, [[0.2, 0.7, 200]]);
  const peaks = peaksOf(audio, 100);
  assert.equal(peaks.length, 100);
  assert.ok(peaks[10] === 0 && Math.max(...peaks) === 1);
  const page = previewPage("Two <clips>", [
    { title: "a.wav", about: "voice af_heart", src: "a.wav", duration: 1, peaks, words: [{ w: "<b>Hi</b>", s: 0.2, e: 0.7 }], cues: [{ name: "start", t: 0.2 }], script: "{cue:start}Hi" },
    { title: "b.wav", about: "", src: "b.wav", duration: 1, peaks, words: [], cues: [] },
  ]);
  assert.equal(page.match(/<article>/g)!.length, 2);
  assert.ok(page.includes("<span>&lt;b&gt;Hi&lt;/b&gt;</span>") && page.includes("<title>Two &lt;clips&gt;</title>"));
  assert.ok(!page.includes("<b>Hi</b>"));
  assert.ok(page.includes("<li>start: 0.20 s</li>") && page.includes("{cue:start}Hi"));
});
