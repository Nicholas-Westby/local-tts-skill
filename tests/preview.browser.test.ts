// The preview page in a real browser: it draws waveforms, plays, and highlights the word that is being spoken.
// Needs Chrome or Chromium (skipped without one) and the models (node local-tts/scripts/setup.ts).
//   node --test tests/preview.browser.test.ts          screenshots land in $PREVIEW_SHOTS if set
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const scripts = fileURLToPath(new URL("../local-tts/scripts/", import.meta.url));
const chrome = ["google-chrome", "chromium", "chromium-browser"].find((name) => spawnSync(name, ["--version"]).status === 0);

test("preview page plays and highlights the current word", { skip: chrome ? false : "no Chrome found" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "preview-"));
  const wav = join(dir, "clip.wav");
  execFileSync("node", [join(scripts, "say.ts"), "--text", "{cue:first}Good morning, everyone. {pause:0.5}{cue:second}Here is the plan for today, in three short steps.", "--out", wav]);
  execFileSync("node", [join(scripts, "preview.ts"), wav]);
  const words: { w: string; s: number; e: number }[] = JSON.parse(readFileSync(join(dir, "clip.json"), "utf8")).words;

  const port = 9400 + Math.floor(Math.random() * 400);
  const browser = spawn(chrome!, ["--headless=new", "--no-sandbox", "--disable-gpu", "--mute-audio", "--autoplay-policy=no-user-gesture-required", `--remote-debugging-port=${port}`, `--user-data-dir=${join(dir, "profile")}`, "--window-size=900,700", "about:blank"], { stdio: "ignore" });
  try {
    let version: { webSocketDebuggerUrl: string } | undefined;
    for (let i = 0; i < 50 && !version; i++) {
      try {
        version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string };
      } catch {
        await sleep(200);
      }
    }
    assert.ok(version, "Chrome did not start");
    const socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    const waiting = new Map<number, (result: any) => void>();
    const errors: string[] = [];
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) waiting.get(message.id)?.(message.result ?? message.error);
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(JSON.stringify(message.params.args));
    };
    let nextId = 1;
    const send = (method: string, params: object = {}, sessionId?: string): Promise<any> => {
      const id = nextId++;
      socket.send(JSON.stringify({ id, method, params, sessionId }));
      return new Promise((resolve) => waiting.set(id, resolve));
    };
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const run = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId)).result?.value;
    await send("Runtime.enable", {}, sessionId);
    await send("Page.enable", {}, sessionId);
    await send("Page.navigate", { url: pathToFileURL(join(dir, "clip.html")).href }, sessionId);
    for (let i = 0; i < 50 && (await run("document.readyState")) !== "complete"; i++) await sleep(100);
    await sleep(300);

    const drawn = await run(`(() => { const c = document.querySelector("canvas"); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; })()`);
    assert.ok(drawn > 500, `the waveform drew ${drawn} pixels`);
    assert.equal(await run(`document.querySelectorAll(".words span").length`), words.length);
    assert.equal(await run(`document.querySelectorAll(".cues li").length`), 2);

    // While it plays, the highlighted word is the one whose time span holds the audio clock.
    await run(`document.querySelector("button").click()`);
    let checked = 0;
    for (let i = 0; i < 12; i++) {
      await sleep(350);
      const seen = await run(`(() => { const a = document.querySelector("audio"); const spans = [...document.querySelectorAll(".words span")]; return { t: a.currentTime, now: spans.findIndex((s) => s.className === "now"), paused: a.paused }; })()`);
      if (seen.paused) break;
      // allow one animation frame of lag on either side of a word boundary
      const fits = (index: number) => index >= 0 && seen.t >= words[index].s - 0.05 && seen.t <= (words[index + 1]?.s ?? words[index].e) + 0.05;
      const inPause = seen.now === -1 && !words.some((w) => seen.t >= w.s + 0.05 && seen.t < w.e - 0.05);
      assert.ok(fits(seen.now) || inPause, `at ${seen.t.toFixed(3)} s the highlighted word was ${seen.now} (${words[seen.now]?.w})`);
      if (seen.now >= 0) checked++;
    }
    assert.ok(checked >= 4, `highlight checked at ${checked} moments`);
    if (process.env.PREVIEW_SHOTS) writeFileSync(join(process.env.PREVIEW_SHOTS, "preview-playing.png"), Buffer.from((await send("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));

    // Clicking a word seeks to its start.
    await run(`document.querySelector("audio").pause()`);
    await run(`document.querySelectorAll(".words span")[5].click()`);
    await sleep(150);
    const t = await run(`document.querySelector("audio").currentTime`);
    assert.ok(t >= words[5].s - 0.01 && t < words[5].s + 0.4, `clicking word 5 (${words[5].s} s) moved the audio to ${t} s`);
    assert.deepEqual(errors, []);
  } finally {
    browser.kill();
  }
});
