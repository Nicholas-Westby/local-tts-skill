// Tests that need no models: markup, audio helpers, loudness, pitch tracking, targets, captions, the preview page.
//   node --test tests/unit.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acousticOnsets, readWav, refineWordEnds, resample, signalStats, trimSilence, writeWav } from "../local-tts/scripts/lib/audio.ts";
import { parse, plainText } from "../local-tts/scripts/lib/markup.ts";
import { lufs, master } from "../local-tts/scripts/lib/master.ts";
import { PERSONAS, TARGETS, parseTargets, score, targetSpec } from "../local-tts/scripts/lib/personas.ts";
import { peaksOf, previewPage } from "../local-tts/scripts/lib/preview.ts";
import { measure, percentile, pitchTrack } from "../local-tts/scripts/lib/prosody.ts";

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

test("markup: sentence splitting keeps cues with their words; phoneme links pass through", () => {
  const script = parse("One two. {cue:x}Three [New York](/nˈu jˈɔɹk/) five. Six!", true);
  assert.deepEqual(script.segments.map((s) => s.text), ["One two.", "Three [New York](/nˈu jˈɔɹk/) five.", "Six!"]);
  assert.deepEqual(script.segments[1].cues, [["x", 0]]);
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
