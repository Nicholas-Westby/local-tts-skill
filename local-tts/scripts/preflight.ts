// Scan a whole script before rendering. No --out means text only, without loading a neural model.
// With --out, render up to 34 words in context and automatically check that WAV.
//
//   node scripts/preflight.ts --script lesson.txt --persona patient-teacher
//   node scripts/preflight.ts --script lesson.txt --persona patient-teacher --out out/test.wav
//   node scripts/preflight.ts --script talk.txt --cast "A=patient-teacher,B=curious-host" --out out/test.wav
//
// Accepts say.ts voice, pacing, lexicon and resource options. Omits timeline padding.
// FILE.wav comes with FILE.json (all findings and source indices) and FILE.check.json (audio checks).
// Exit 0 for a completed scan or passing sample, 1 for audio warnings, 2 for errors or failed checks.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WAV_SUFFIX } from "./lib/audio.ts";
import { runCli } from "./lib/cli.ts";

// Sequential processes keep Kokoro and the speech recogniser out of memory at the same time.
function run(name: string, args: string[]) {
  const child = spawnSync(process.execPath, [fileURLToPath(new URL(name, import.meta.url)), ...args], { stdio: "inherit" });
  if (child.error) throw new Error(`could not run ${name}: ${child.error.message}`);
  return child.status ?? 2;
}

await runCli(import.meta.url, {
  strict: false, allowPositionals: true, options: { out: { type: "string" }, threads: { type: "string" } },
}, ({ values }) => {
  const status = run("say.ts", [...process.argv.slice(2), "--sample"]);
  if (status !== 0 || typeof values.out !== "string") return status;
  const threads = typeof values.threads === "string" ? ["--threads", values.threads] : [];
  return run("check.ts", [values.out, "--json", values.out.replace(WAV_SUFFIX, ".check.json"), ...threads]);
});
