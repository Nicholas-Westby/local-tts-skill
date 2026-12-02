// Measure every English voice, unmodified, on three scripts and write the skill's voice table (assets/voices.json).
//   node tests/tools/survey.ts
import { readFileSync, writeFileSync } from "node:fs";
import { refineWordEnds, round } from "../../local-tts/scripts/lib/audio.ts";
import { Kokoro, SAMPLE_RATE } from "../../local-tts/scripts/lib/kokoro.ts";
import { ASSETS } from "../../local-tts/scripts/lib/paths.ts";
import { measure } from "../../local-tts/scripts/lib/prosody.ts";
import { produce } from "../../local-tts/scripts/lib/render.ts";

const scripts = ["tech_overview", "product_intro", "calm_narrator"].map((name) => readFileSync(new URL(`../fixtures/scripts/${name}.txt`, import.meta.url), "utf8"));
const engine = await Kokoro.load({});
const keys = ["f0_median_hz", "f0_range_st", "words_per_min", "final_fall_st"] as const;
const table: Record<string, Record<string, number>> = {};
for (const voice of engine.voiceNames.filter((v) => /^[ab][fm]_/.test(v))) {
  const sums: Record<string, number[]> = {};
  for (const script of scripts) {
    const made = await produce(engine, script, { voice });
    const delivery = measure(made.audio, SAMPLE_RATE, refineWordEnds(made.audio, SAMPLE_RATE, made.words));
    for (const key of keys) if (delivery[key] !== undefined) (sums[key] ??= []).push(delivery[key]!);
  }
  table[voice] = Object.fromEntries(keys.map((key) => [key, round(sums[key].reduce((a, b) => a + b, 0) / sums[key].length, key === "final_fall_st" || key === "f0_range_st" ? 1 : 0)]));
  console.log(voice, JSON.stringify(table[voice]));
}
// Kokoro's own grade of the training data behind each voice (hexgrad/Kokoro-82M VOICES.md), which no measurement here can see.
const GRADES: Record<string, string> = {"af_heart": "A", "af_bella": "A-", "af_nicole": "B-", "af_aoede": "C+", "af_kore": "C+", "af_sarah": "C+", "af_alloy": "C", "af_nova": "C", "af_sky": "C-", "af_jessica": "D", "af_river": "D", "am_fenrir": "C+", "am_michael": "C+", "am_puck": "C+", "am_echo": "D", "am_eric": "D", "am_liam": "D", "am_onyx": "D", "am_santa": "D-", "am_adam": "F+", "bf_emma": "B-", "bf_isabella": "C", "bf_alice": "D", "bf_lily": "D", "bm_fable": "C", "bm_george": "C", "bm_lewis": "D+", "bm_daniel": "D"};
const names = Object.keys(table).sort();
writeFileSync(`${ASSETS}/voices.json`, "{\n" + names.map((name, i) => ` "${name}": ${JSON.stringify({ grade: GRADES[name], ...table[name] })}${i < names.length - 1 ? "," : ""}`).join("\n") + "\n}\n");
