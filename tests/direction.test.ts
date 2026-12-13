// Script direction and preflight use the dictionaries and voice packs without opening a neural model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { castFrom, dialogue, pronunciations, resolveCast } from "../local-tts/scripts/lib/direction.ts";
import { Kokoro } from "../local-tts/scripts/lib/kokoro.ts";
import { EMPH, displayText, parse, plainText, splitWords } from "../local-tts/scripts/lib/markup.ts";
import { balanceVoices, lufs } from "../local-tts/scripts/lib/master.ts";
import { PERSONAS } from "../local-tts/scripts/lib/personas.ts";
import { preflight, describePreflight } from "../local-tts/scripts/lib/preflight.ts";
import { previewPage } from "../local-tts/scripts/lib/preview.ts";
import { readScript, scriptTokens } from "../local-tts/scripts/lib/render.ts";

const voice = "af_heart";
const engine = await Kokoro.load({ textOnly: true });

test("casts validate each speaker and allow wrapped lines, clocks and punctuation in prose", () => {
  const cast = resolveCast(castFrom("Jo=curious-host,Dr. Lee=patient-teacher"));
  const turns = dialogue("Jo:When?\nDr. Lee: The talk starts at\n12:30 today.", cast);
  assert.deepEqual(parse(turns).segments.map((s) => s.speaker), ["Jo", "Dr. Lee"]);
  assert.equal(plainText(parse(turns)), "When? The talk starts at 12:30 today.");
  assert.equal(plainText(parse("Note: Come at 12:30.")), "Note: Come at 12:30.");
  assert.throws(() => dialogue("Jo: Hello!\nJoe: Hi.", cast), /line 2/);
  assert.throws(() => dialogue("Hello!", cast), /line 1/);
  assert.throws(() => castFrom("Jo=first,Jo=second"), /--cast/);
  assert.throws(() => resolveCast({ Jo: "unknown" }), /unknown persona/);
  assert.throws(() => resolveCast({ Jo: { voice, speed: 0 } }), /speed/);
  assert.throws(() => resolveCast({ Jo: { voice, gap: -0.2 } }), /gap/);
  assert.throws(() => engine.style("af_heart*0+af_bella*0"), /positive/);
  assert.throws(() => engine.style("af_heart*-1+af_bella*2"), /weight/);
});

test("a cast keeps the voice and pace of each turn local, including inline changes", async () => {
  const cast = { Jo: { persona: "curious-host", speed: 1.1 }, Lee: { voice: "bf_emma", speed: 0.9, gap: 0.7 } };
  const source = "Jo: {speed:1.2}{voice:am_puck}What now?\nLee: We walk to the harbour.\nJo: How far?";
  const { segments: parts } = await readScript(engine, source, { voice, cast });
  assert.deepEqual(parts.map((s) => s.voice), ["am_puck", "bf_emma", PERSONAS["curious-host"].voice]);
  assert.deepEqual(parts.map((s) => s.speed), [1.2, 0.9, 1.128]);
  assert.equal(parts[1].gapAfter, 0.7);
  assert.equal(parts[1].tokens!.find((t) => t.text === "harbour")?.phonemes, "hˈɑːbə");
  assert.equal(displayText(plainText({ segments: parts, endCues: [], pauseAfter: 0 })), "What now? We walk to the harbour. How far?");
});

test("teaching makes room for questions, dense ideas and recaps while respecting manual timing", async () => {
  const source = "{at:2}Why does it matter? Wait here. The API reloads 120 objects. {cue:rule}Remember the rule. {pause:0}{speed:1.1}One last thing.";
  const script = await readScript(engine, source, { voice, pacing: "teaching" });
  const [question, brief, dense, recap, last] = script.segments;
  assert.ok(question.gapAfter! > recap.gapAfter! && recap.gapAfter! > brief.gapAfter!);
  assert.ok(brief.speed! > 1 && dense.speed! < 1 && recap.speed! < 1);
  assert.deepEqual(script.segments.map((s) => s.at), [2, undefined, undefined, undefined, undefined]);
  assert.deepEqual(recap.cues, [["rule", 0]]);
  assert.equal(last.speed, 1.1);
  assert.ok(last.explicitPause && !last.pauseBefore);
  const fixed = await readScript(engine, source, { voice, pacing: "teaching", fixedGap: true, gap: 0.2 });
  assert.ok(fixed.segments.every((s) => s.gapAfter === 0.2));
  assert.equal((await readScript(engine, source, { voice, pacing: "steady" })).segments.length, 2);
});

test("a pronunciation sheet keeps word indices and lets a local link win", async () => {
  const source = "Meet “Novalume,” [Novalume](=Nova Bloom) and Novalume’s {cue:last}Zentra.";
  const lexicon = { Novalume: "Nova Loom", Zentra: "/zˈɛntɹə/" };
  const script = await readScript(engine, source, { voice, lexicon });
  assert.equal(displayText(plainText(script)), "Meet “Novalume,” Novalume and Novalume’s Zentra.");
  assert.deepEqual(script.segments[0].cues, [["last", 5]]);
  const tokens = await scriptTokens(engine, script, voice);
  assert.deepEqual(tokens.flatMap((t) => t.as ? [t.as] : []), ["Nova Loom", "Nova Bloom", "Nova Loom's"]);
  assert.equal(tokens.find((t) => t.text === "Zentra")?.phonemes, "zˈɛntɹə");
  assert.throws(() => pronunciations({ test: "/☃x/" }), /phonemes/);
  assert.throws(() => pronunciations({ test: "{pause:8}" }), /lexicon/);
  assert.throws(() => pronunciations({ "two words": "one" }), /lexicon/);
});

test("preflight scans to the end, carries the original reading into excerpts and ignores timeline padding", async () => {
  const source = "She has {speed:0.95}read every book. {speed}Read a book now. " + "It was a fine day. ".repeat(100)
    + "{at:600}Welcome to {emph}Novalume and Novalume. {pause:25}";
  const script = await readScript(engine, source, { voice, pacing: "teaching" });
  const { sample, report } = preflight(engine, script);
  const full = splitWords(plainText(script));
  assert.equal(report.total_words, full.length);
  assert.ok(report.sample_words <= 34 && report.ranges.length <= 3);
  assert.equal(report.sample_words, splitWords(plainText(sample)).length);
  assert.deepEqual(report.ranges.flatMap((r) => full.slice(r.first_word, r.first_word + r.n_words)), splitWords(plainText(sample)));
  assert.ok(sample.segments.every((s) => !s.pauseBefore && s.at === undefined));
  assert.equal(sample.pauseAfter, 0);
  assert.deepEqual(sample.segments.flatMap((s) => s.cues), [[EMPH, 2]]);
  const name = report.findings[0];
  assert.equal(name.reason, "guessed");
  assert.deepEqual(name.words, [full.length - 3, full.length - 1]);
  assert.ok(name.sample_word !== undefined && name.sample_source_word === name.words[0]);
  assert.equal(splitWords(plainText(sample))[name.sample_word], "Novalume");
  const readings = report.findings.filter((f) => f.text.toLowerCase() === "read");
  assert.deepEqual(readings.map((f) => f.reading), ["past", "present"]);
  assert.match(readings[0].context, /She has read/);
  assert.match(describePreflight(report).join("\n"), /Alternative present: \[read\]/);
  const said = await scriptTokens(engine, sample, voice);
  assert.deepEqual(said.filter((t) => t.chosen).map((t) => t.phonemes), ["ɹˈɛd", "ɹˈid"]);
  await assert.rejects(engine.synth("Hello.", voice), /textOnly/);
});

test("preflight auditions different voices and the preview labels turns without adding timed words", async () => {
  const cast = castFrom("Jo=curious-host,Lee=patient-teacher");
  const script = await readScript(engine, "Jo: Good morning.\nLee: Hello. How are you?", { voice, cast });
  const { sample } = preflight(engine, script);
  assert.deepEqual(sample.segments.map((s) => s.speaker), ["Jo", "Lee"]);
  const page = previewPage("Talk", [{
    title: "Hello", about: "", src: "a.mp3", duration: 3, peaks: [1], cues: [],
    segments: [{ speaker: "Jo", first_word: 0 }, { speaker: "Jo", first_word: 1 }, { speaker: "Lee", first_word: 2 }],
    words: ["Good", "morning.", "Hello."].map((w, i) => ({ w, s: i, e: i + 1 })),
  }]);
  assert.match(page, /<b>Jo<\/b> <span>Good<\/span> <span>morning\.<\/span> <br><b>Lee<\/b> <span>Hello\.<\/span>/);
});

test("voice balancing narrows loudness differences without flattening a speaker's delivery", () => {
  const sr = 24000;
  const audio = Float32Array.from({ length: 3 * sr }, (_, i) => [0.1, 0.3, 0.15][Math.floor(i / sr)] * Math.sin(2 * Math.PI * i / 24));
  const level = (i: number) => lufs(audio.subarray(i * sr, (i + 1) * sr), sr)!;
  const dynamic = level(2) - level(0);
  const spread = level(1) - level(0);
  balanceVoices(audio, sr, ["a", "b", "a"].map((voice, start) => ({ voice, start, end: start + 1 })));
  assert.ok(Math.abs(level(2) - level(0) - dynamic) < 0.01);
  assert.ok(Math.abs(level(1) - level(0)) < spread / 2);
});
