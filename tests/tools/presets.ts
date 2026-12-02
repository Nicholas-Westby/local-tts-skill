// Render every persona preset several times on a script of its kind and report how reliably it meets its targets.
//   node tests/tools/presets.ts [renders=3] [fp32|int8] [persona,persona]
import { readFileSync } from "node:fs";
import { Kokoro, type Precision, SAMPLE_RATE } from "../../local-tts/scripts/lib/kokoro.ts";
import { PERSONAS, TARGETS, score } from "../../local-tts/scripts/lib/personas.ts";
import { measure } from "../../local-tts/scripts/lib/prosody.ts";
import { produce } from "../../local-tts/scripts/lib/render.ts";

const SCRIPTS: Record<string, string> = {
  "excited-explainer": "tech_overview_directed.txt",
  "confident-presenter": "product_intro_directed.txt",
  "calm-narrator": "calm_narrator.txt",
  "warm-storyteller": "bedtime_story.txt",
  "brisk-announcer": "service_update.txt",
};
const renders = Number(process.argv[2] ?? 3);
const engine = await Kokoro.load({ precision: process.argv[3] as Precision | undefined });
for (const [name, preset] of Object.entries(PERSONAS)) {
  if (process.argv[4] && !process.argv[4].split(",").includes(name)) continue;
  const source = readFileSync(new URL(`../fixtures/scripts/${SCRIPTS[preset.targets]}`, import.meta.url), "utf8");
  const seen: Record<string, number[]> = {};
  let full = 0;
  for (let i = 0; i < renders; i++) {
    const made = await produce(engine, source, { voice: preset.voice, gap: preset.gap, splitSentences: preset.splitSentences });
    const scored = score(measure(made.audio, SAMPLE_RATE, made.words), TARGETS[preset.targets]);
    if (scored.met === scored.of) full++;
    for (const row of scored.rows) (seen[row.name] ??= []).push(row.value ?? NaN);
  }
  const rows = TARGETS[preset.targets].targets.map((t) => `${t.name} ${Math.min(...seen[t.name])}..${Math.max(...seen[t.name])} [${t.lo ?? ""}..${t.hi ?? ""}]`);
  console.log(`${name.padEnd(28)} ${full}/${renders} full   ${rows.join("   ")}`);
}
