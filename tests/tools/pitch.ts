// Dump the pitch track of a WAV as JSON, for comparison with Praat.
//   node tests/tools/pitch.ts in.wav out.json
import { writeFileSync } from "node:fs";
import { readWav } from "../../local-tts/scripts/lib/audio.ts";
import { pitchTrack } from "../../local-tts/scripts/lib/prosody.ts";
const { audio, sampleRate } = readWav(process.argv[2]);
const t0 = performance.now();
const { times, f0 } = pitchTrack(audio, sampleRate);
const ms = performance.now() - t0;
writeFileSync(process.argv[3], JSON.stringify({ times: Array.from(times), f0: Array.from(f0), ms }));
