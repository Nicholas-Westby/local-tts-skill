// Raw word starts from the model (before the assembler corrects them) against the acoustic onset, per voice.
//   node tests/tools/onsets.ts am_fenrir,af_heart
import { readFileSync } from "node:fs";
import { frameRms } from "../../local-tts/scripts/lib/audio.ts";
import { Kokoro, SAMPLE_RATE as sr } from "../../local-tts/scripts/lib/kokoro.ts";
import { master } from "../../local-tts/scripts/lib/master.ts";
const sentences: string[] = JSON.parse(readFileSync(new URL("../fixtures/timing_sentences.json", import.meta.url), "utf8"));
const engine = await Kokoro.load({});
const pct = (v: number[], p: number) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
for (const voice of process.argv[2].split(",")) {
  for (const mastered of [false, true]) {
    const errors: number[] = [];
    const byClass: Record<string, number[]> = {};
    for (const sentence of sentences) {
      const speech = await engine.synth(sentence, voice, 1);
      const pad = new Float32Array(Math.floor(0.25 * sr));
      let audio: Float32Array = new Float32Array(pad.length * 2 + speech.audio.length);
      audio.set(speech.audio, pad.length);
      if (mastered) audio = master(audio, sr).audio;
      const hop = Math.floor(sr * 0.005);
      const rms = frameRms(audio, sr, 5);
      const thr = rms.reduce((m, v) => Math.max(m, v), 0) * 10 ** (-30 / 20);
      speech.words.forEach((w, i) => {
        if (i > 0 && !/[,.;:!?]$/.test(speech.words[i - 1].w)) return;
        const s = w.s + 0.25;
        const from = Math.max(0, Math.floor(((s - 0.25) * sr) / hop)), to = Math.min(rms.length, Math.floor(((s + 0.25) * sr) / hop));
        if (rms[from] > thr || rms[from + 1] > thr) return;
        let k = from; while (k < to && rms[k] <= thr) k++;
        if (k >= to) return;
        const e = (s - (k * hop) / sr) * 1000;
        errors.push(e);
        const c = /^[aeiou]/i.test(w.w) ? "vowel" : /^[mnlrwy]/i.test(w.w) ? "sonorant" : /^[szfvh]|^th|^sh/i.test(w.w) ? "fricative" : "stop";
        (byClass[c] ??= []).push(e);
      });
    }
    const cls = Object.entries(byClass).map(([c, v]) => `${c} ${pct(v, 50).toFixed(0)} (n${v.length})`).join(", ");
    console.log(`${voice.padEnd(12)} ${mastered ? "mastered" : "raw     "} n=${errors.length} median ${pct(errors, 50).toFixed(0)} p10 ${pct(errors, 10).toFixed(0)} p90 ${pct(errors, 90).toFixed(0)} min ${Math.min(...errors).toFixed(0)} max ${Math.max(...errors).toFixed(0)} | ${cls}`);
  }
}
