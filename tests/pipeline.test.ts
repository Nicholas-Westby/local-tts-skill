// End-to-end tests of the scripts with the real models. Run `node local-tts/scripts/setup.ts` first
// (add --int8 to include the 8-bit test). Takes a few minutes.
//   node --test tests/pipeline.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { concat, readWav, silence, writeWav } from "../local-tts/scripts/lib/audio.ts";
import { MODELS } from "../local-tts/scripts/lib/paths.ts";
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
    assert.equal(run("say.ts", "--script", fixture(kind[preset.targets]), "--persona", name, "--out", wav).status, 0, name);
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

test("a text longer than one model call is spoken whole", { skip }, () => {
  const wav = join(dir, "long.wav");
  const text = ["tech_overview", "product_intro", "calm_narrator", "bedtime_story", "service_update"].map((name) => readFileSync(fixture(name), "utf8").trim()).join("\n\n");
  const script = join(dir, "long.txt");
  writeFileSync(script, text);
  assert.equal(run("say.ts", "--script", script, "--out", wav).status, 0);
  const data = sidecar(wav);
  assert.equal(data.words.length, text.split(/\s+/).length);
  assert.ok(data.duration_s > 60, `${data.duration_s} s`);
  const report = join(dir, "long.report.json");
  run("check.ts", wav, "--json", report);
  const { wer, status } = JSON.parse(readFileSync(report, "utf8"));
  assert.ok(wer <= 0.02 && status !== "fail", `WER ${wer}, ${status}`);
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

test("phonemes: overrides are used, British voices use British sounds, unknown words are flagged", { skip }, () => {
  const us = run("say.ts", "--text", "The [Kokoro](/kəkˈɔɹO/) harbour, by Novalume.", "--phonemes").out;
  assert.match(us, /Kokoro +\/kəkˈɔɹO\//);
  assert.match(us, /harbour +\/hˈɑɹbəɹ\//);
  assert.match(us, /Novalume .*guessed/);
  assert.match(run("say.ts", "--voice", "bf_emma", "--text", "The harbour.", "--phonemes").out, /harbour +\/hˈɑːbə\//);
  // a word forced to other sounds is checked against those sounds, not against its spelling
  const wav = join(dir, "names.wav");
  assert.equal(run("say.ts", "--text", "Welcome to [Nguyen](/wˈɪn/) and [Saoirse](/sˈɪɹʃə/) Analytics, where every Kubernetes cluster is monitored around the clock.", "--out", wav).status, 0);
  const checked = run("check.ts", wav);
  assert.equal(checked.status, 0, checked.out);
  assert.match(checked.out, /given in phonemes and written by the recogniser: "Nguyen" as "/);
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
  assert.match(run("say.ts", "--text", "Hi.", "--persona", "pirate", "--out", out).err, /unknown persona "pirate"; choose from: excited-explainer/);
  assert.match(run("say.ts", "--text", "Hi.", "--voice", "zz_nobody", "--out", out).err, /unknown voice "zz_nobody"/);
  assert.match(run("say.ts", "--text", "Hi.").err, /--out FILE\.wav is required/);
  assert.match(run("say.ts", "--text", "Hi {loud} there.", "--out", out).err, /unknown directive \{loud\}/);
  assert.match(run("check.ts", join(dir, "short.wav"), "--targets", "tempo=3").err, /cannot read target/);
  assert.match(run("say.ts", "--loud").err, /Unknown option '--loud' \(--help lists the options\)/);
  for (const result of [run("say.ts", "--text", "Hi."), run("say.ts", "--loud"), run("check.ts", join(dir, "missing.wav")), run("captions.ts"), run("tune.ts", "--text", "Hi.", "--out", out)]) assert.equal(result.status, 2);
  for (const script of ["say.ts", "check.ts", "captions.ts", "preview.ts", "tune.ts", "setup.ts"]) {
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
