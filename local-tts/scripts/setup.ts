// One-time setup: installs two npm packages and downloads the models into LOCAL_TTS_HOME
// (default ~/.cache/local-tts, about 0.5 GB). Safe to run again: finished steps are skipped and an
// interrupted download continues where it stopped.
//
//   node scripts/setup.ts            everything the other scripts need
//   node scripts/setup.ts --int8     also the 8-bit Kokoro model (114 MB) for `say.ts --precision int8`
//   node scripts/setup.ts --verify   re-hash every downloaded file, and download again any that changed
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { readArgs } from "./lib/cli.ts";
import { HOME, MODELS } from "./lib/paths.ts";

const PACKAGES: Record<string, string> = { "onnxruntime-node": "1.31.1", phonemizer: "1.2.1" };

const KOKORO = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/";
const MISAKI = "https://raw.githubusercontent.com/hexgrad/misaki/e820629b96334db28227df37f280e4836d46fadb/misaki/data/";
const MOONSHINE = "https://huggingface.co/onnx-community/moonshine-base-ONNX/resolve/b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad/";
const CMUDICT = "https://raw.githubusercontent.com/cmusphinx/cmudict/74790861f652b15e4ac49015a90074ad62a27690/";

interface Download {
  name: string;
  url: string;
  bytes: number;
  sha256: string;
  optional?: boolean;
}
const FILES: Download[] = [
  { name: "kokoro-v1.0.onnx", url: KOKORO + "kokoro-v1.0.onnx", bytes: 325505369, sha256: "beb0d1848dee9a49da392cc3df26958d46cfa35d321edf434f52949153f0df3a" },
  { name: "kokoro-v1.0.int8.onnx", url: KOKORO + "kokoro-v1.0.int8.onnx", bytes: 114119327, sha256: "ae315a79b623f244700e4afb9246c46a26066782e049ba174bf3ba433970ee9c", optional: true },
  { name: "voices-v1.0.bin", url: KOKORO + "voices-v1.0.bin", bytes: 28214398, sha256: "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d" },
  { name: "us_gold.json", url: MISAKI + "us_gold.json", bytes: 3000469, sha256: "dc414872a49a28ae6c141463d502fd945f3b2fde040484fdc47d00cc4612686f" },
  { name: "us_silver.json", url: MISAKI + "us_silver.json", bytes: 3099517, sha256: "de8f67be911bb6c659187b4a65fd966b6a30e56350e0f790d763210b053ac475" },
  { name: "gb_gold.json", url: MISAKI + "gb_gold.json", bytes: 2838552, sha256: "29e62f4b60261c88f7f3c2c7811ca3825978948090b72d2b27d565b729282f71" },
  { name: "gb_silver.json", url: MISAKI + "gb_silver.json", bytes: 3663898, sha256: "48131e2d92ccc41655f4543e87e0f938e71463eb5a54be7f0693bb712ebb6bce" },
  { name: "cmudict.dict", url: CMUDICT + "cmudict.dict", bytes: 3618488, sha256: "81917843c7f44ce2b094ac63873c2c7a4cf802040792c455ba3ca406891c3d22" },
  { name: "moonshine-base-encoder.onnx", url: MOONSHINE + "onnx/encoder_model_quantized.onnx", bytes: 20513063, sha256: "1dd9ab0a7f987113d30affcba5a068d11c8f90fa0223caa3e491ade431ad9751" },
  { name: "moonshine-base-decoder.onnx", url: MOONSHINE + "onnx/decoder_model_merged_quantized.onnx", bytes: 42498870, sha256: "cc9f3cd6698a369c6008b41aa60aa3fb3322e7f03c9bdf19d8e6b7200afca4f3" },
  { name: "moonshine-base-tokenizer.json", url: MOONSHINE + "tokenizer.json", bytes: 3761754, sha256: "7b913404bdd039af4756783218af4440bc07fb7d6d8258d677e34f95b3ec416f" },
];

const { values: flags } = readArgs(import.meta.url, { options: { int8: { type: "boolean" }, verify: { type: "boolean" } } });
const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

/** Only one setup may write to HOME at a time. Returns the function that releases the lock. */
function lock(): () => void {
  const path = join(HOME, "setup.lock");
  for (let announced = false; ; ) {
    try {
      const fd = openSync(path, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return () => rmSync(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    let ownerAlive = true;
    try {
      process.kill(Number(readFileSync(path, "utf8")), 0);
    } catch {
      ownerAlive = false; // the setup that held the lock is gone
    }
    if (!ownerAlive) rmSync(path, { force: true });
    else {
      if (!announced) console.log("another setup is running; waiting for it to finish");
      announced = true;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
  }
}

function installPackages(): void {
  const installed = (name: string) => {
    try {
      return JSON.parse(readFileSync(join(HOME, "node_modules", name, "package.json"), "utf8")).version;
    } catch {
      return undefined;
    }
  };
  if (Object.entries(PACKAGES).every(([name, version]) => installed(name) === version)) return;
  console.log(`installing ${Object.keys(PACKAGES).join(" and ")} into ${HOME}`);
  writeFileSync(join(HOME, "package.json"), JSON.stringify({ name: "local-tts-home", private: true, dependencies: PACKAGES }, null, 2));
  const npm = spawnSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"], {
    cwd: HOME,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: "skip" }, // CPU only: do not fetch GPU libraries
  });
  if (npm.error) throw new Error(`could not run npm: ${npm.error.message}`);
  if (npm.status !== 0) throw new Error(`npm install failed with exit code ${npm.status}`);
  // The runtime ships binaries for five platforms (290 MB); keep this one.
  const bin = join(HOME, "node_modules", "onnxruntime-node", "bin");
  for (const api of readdirSync(bin)) {
    if (!existsSync(join(bin, api, process.platform, process.arch))) continue;
    for (const os of readdirSync(join(bin, api))) {
      for (const arch of readdirSync(join(bin, api, os))) {
        if (os !== process.platform || arch !== process.arch) rmSync(join(bin, api, os, arch), { recursive: true });
      }
    }
  }
}

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Download one file, continuing a partial download left by an interrupted run. Returns whether it had to. */
async function fetchFile(file: Download): Promise<boolean> {
  const target = join(MODELS, file.name);
  if (existsSync(target) && statSync(target).size === file.bytes && (!flags.verify || (await sha256(target)) === file.sha256)) return false;
  const part = `${target}.part`;
  for (let attempt = 1; ; attempt++) {
    try {
      let have = existsSync(part) ? statSync(part).size : 0;
      if (have >= file.bytes) have = 0;
      let response = await fetch(file.url, have ? { headers: { Range: `bytes=${have}-` } } : {});
      if (have && response.status !== 206) {
        have = 0; // the server will not continue from the middle: start again
        if (!response.ok) response = await fetch(file.url);
      }
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      console.log(`downloading ${file.name} (${megabytes(file.bytes)}${have ? `, continuing from ${megabytes(have)}` : ""})`);
      const out = createWriteStream(part, { flags: have ? "a" : "w" });
      let received = have;
      let shown = Math.floor((have / file.bytes) * 4);
      for await (const chunk of response.body) {
        received += chunk.length;
        if (!out.write(chunk)) await once(out, "drain");
        if (file.bytes > 5e7 && received < file.bytes && Math.floor((received / file.bytes) * 4) > shown) console.log(`  ${(shown = Math.floor((received / file.bytes) * 4)) * 25}%`);
      }
      out.end();
      await once(out, "finish");
      if (received !== file.bytes) throw new Error(`got ${received} bytes, expected ${file.bytes}`);
      if ((await sha256(part)) !== file.sha256) {
        rmSync(part, { force: true });
        throw new Error("checksum mismatch");
      }
      renameSync(part, target);
      return true;
    } catch (error) {
      if (attempt < 3) continue;
      const proxy = (process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY ? " (a proxy is configured: set NODE_USE_ENV_PROXY=1 so Node uses it)" : "";
      throw new Error(`could not download ${file.url}: ${(error as Error).message}${proxy}. Run setup again to continue where it stopped.`);
    }
  }
}

/** Speak a sentence and recognise it again: proof that the packages, the models and this CPU work together. */
async function selfTest(): Promise<void> {
  const { Kokoro, SAMPLE_RATE } = await import("./lib/kokoro.ts");
  const { Recognizer } = await import("./lib/asr.ts");
  const sentence = "Local text to speech is ready.";
  const started = performance.now();
  const speech = await (await Kokoro.load()).synth(sentence);
  const heard = await (await Recognizer.load()).transcribe(speech.audio, SAMPLE_RATE);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  if (letters(heard) !== letters(sentence)) throw new Error(`self-test failed: spoke "${sentence}", recognised "${heard}"`);
  console.log(`ready: spoke and recognised a ${(speech.audio.length / SAMPLE_RATE).toFixed(1)} s test sentence in ${seconds} s (${HOME})`);
}

try {
  mkdirSync(MODELS, { recursive: true });
  const unlock = lock();
  try {
    installPackages();
    const wanted = FILES.filter((file) => !file.optional || flags.int8 || existsSync(join(MODELS, file.name)));
    let fetched = 0;
    for (const file of wanted) if (await fetchFile(file)) fetched++;
    if (flags.verify) console.log(`checked ${wanted.length} files against their checksums: ${fetched ? `${fetched} downloaded again` : "all intact"}`);
  } finally {
    unlock();
  }
  await selfTest().catch((error: Error) => {
    throw new Error(`${error.message.startsWith("self-test") ? error.message : `self-test failed: ${error.message}`}${flags.verify ? "" : "\nA downloaded file may be damaged: run setup.ts --verify"}`);
  });
} catch (error) {
  console.error(`setup: ${(error as Error).message}`);
  process.exit(1);
}
