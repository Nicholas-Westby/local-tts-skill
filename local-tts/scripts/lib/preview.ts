// One HTML page for listening to clips: a waveform to click on, and the words of the script with the current
// word highlighted as the audio plays. No script here can judge how a clip sounds; this page is how a person does.
import type { TimedWord } from "./audio.ts";

export interface PreviewClip {
  title: string;
  /** One line under the title: voice, length. */
  about: string;
  /** The audio's URL: a data: URI for a page that is one file, or a path relative to the page. */
  src: string;
  duration: number;
  /** The waveform's outline: the peak level of each slice, 0 to 1. */
  peaks: number[];
  words: TimedWord[];
  segments?: { speaker?: string; first_word: number }[];
  cues: { name: string; t: number }[];
  /** The script as it was written, shown folded away. */
  script?: string;
}

export function peaksOf(audio: Float32Array, slices = 800): number[] {
  const peaks: number[] = [];
  for (let i = 0; i < slices; i++) {
    let peak = 0;
    for (let j = Math.floor((i * audio.length) / slices); j < Math.floor(((i + 1) * audio.length) / slices); j++) peak = Math.max(peak, Math.abs(audio[j]));
    peaks.push(peak);
  }
  const top = Math.max(...peaks, 1e-9);
  return peaks.map((p) => Math.round((p / top) * 1000) / 1000);
}

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const STYLE = `
:root { color-scheme: light dark; --ink: #1d1d1b; --soft: #6c6c66; --paper: #f7f7f4; --card: #fff; --line: #dcdcd4; --wave: #b4b8c2; --played: #2c6bd1; --now: #c2410c; --on-now: #fff; }
@media (prefers-color-scheme: dark) { :root { --ink: #ececea; --soft: #a3a39c; --paper: #151515; --card: #1e1e1e; --line: #3a3a38; --wave: #5b5f69; --played: #74a9ff; --now: #ffa94d; --on-now: #1d1d1b; } }
body { margin: 0; padding: 24px 16px 48px; background: var(--paper); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 860px; margin: 0 auto; }
h1 { font-size: 1.4rem; margin: 0 0 6px; }
.intro { color: var(--soft); margin: 0 0 20px; }
.intro a { color: var(--played); }
article { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 16px; margin: 0 0 16px; }
h2 { font-size: 1.05rem; margin: 0; }
.about { color: var(--soft); font-size: 0.85rem; margin: 2px 0 10px; overflow-wrap: anywhere; }
.player { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
button { flex: none; width: 44px; height: 44px; border-radius: 50%; border: 1px solid var(--line); background: var(--paper); color: var(--ink); font-size: 15px; cursor: pointer; }
canvas { flex: 1 1 240px; min-width: 0; height: 72px; cursor: pointer; touch-action: none; }
.time { flex: none; min-width: 7.6em; margin-left: auto; text-align: right; white-space: nowrap; color: var(--soft); font-size: 0.85rem; font-variant-numeric: tabular-nums; }
.words { margin: 12px 0 0; line-height: 1.9; }
.words span { padding: 2px 1px; border-radius: 3px; cursor: pointer; }
.words .said { color: var(--soft); }
.words .now { background: var(--now); color: var(--on-now); }
.words b { display: inline-block; min-width: 3em; font-size: 0.85rem; color: var(--played); }
.cues { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 10px 0 0; padding: 0; list-style: none; color: var(--soft); font-size: 0.85rem; }
.cues .hit { color: var(--now); font-weight: 600; }
details { margin: 10px 0 0; color: var(--soft); font-size: 0.85rem; }
pre { margin: 6px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 0.8rem/1.5 ui-monospace, monospace; color: var(--ink); }
`;

// Runs in the page. Each clip: draw the waveform, follow the audio, mark the word being spoken.
const SCRIPT = `
const clips = JSON.parse(document.getElementById("clips").textContent);
const color = (name) => getComputedStyle(document.documentElement).getPropertyValue(name);
const clock = (t) => Math.floor(t / 60) + ":" + (t % 60).toFixed(1).padStart(4, "0");
let current = null;
document.querySelectorAll("article").forEach((card, n) => {
  const clip = clips[n];
  const audio = card.querySelector("audio"), button = card.querySelector("button"), canvas = card.querySelector("canvas");
  const time = card.querySelector(".time"), spans = [...card.querySelectorAll(".words span")], cues = [...card.querySelectorAll(".cues li")];
  // a word stays lit until the next one starts, unless a pause follows it
  const until = clip.words.map((w, i) => (clip.words[i + 1] && clip.words[i + 1].s - w.e < 0.15 ? clip.words[i + 1].s : w.e));
  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight, ratio = devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    const g = canvas.getContext("2d");
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    const bars = Math.max(1, Math.floor(w / 3)), played = color("--played"), rest = color("--wave");
    for (let i = 0; i < bars; i++) {
      const from = Math.floor(i * clip.peaks.length / bars), to = Math.max(from + 1, Math.floor((i + 1) * clip.peaks.length / bars));
      let peak = 0;
      for (let j = from; j < to; j++) peak = Math.max(peak, clip.peaks[j]);
      const bar = Math.max(1, peak * (h - 4));
      g.fillStyle = (i + 0.5) / bars * clip.duration <= audio.currentTime ? played : rest;
      g.fillRect(i * 3, (h - bar) / 2, 2, bar);
    }
    g.fillStyle = color("--now");
    for (const cue of clip.cues) g.fillRect(cue.t / clip.duration * w, 0, 1.5, h);
  }
  function update() {
    const t = audio.currentTime;
    spans.forEach((span, i) => { span.className = t >= clip.words[i].s && t < until[i] ? "now" : t >= until[i] ? "said" : ""; });
    cues.forEach((item, i) => { item.className = t >= clip.cues[i].t && t < clip.cues[i].t + 0.6 ? "hit" : ""; });
    time.textContent = clock(t) + " / " + clock(clip.duration);
    draw();
  }
  function follow() { update(); if (!audio.paused) requestAnimationFrame(follow); }
  function seek(event) {
    const box = canvas.getBoundingClientRect();
    audio.currentTime = Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1) * clip.duration;
    update();
  }
  audio.addEventListener("play", () => { if (current && current !== audio) current.pause(); current = audio; button.textContent = "\\u275A\\u275A"; button.setAttribute("aria-label", "Pause"); follow(); });
  audio.addEventListener("pause", () => { button.textContent = "\\u25B6"; button.setAttribute("aria-label", "Play"); update(); });
  audio.addEventListener("seeked", update);
  button.addEventListener("click", () => (audio.paused ? audio.play() : audio.pause()));
  canvas.addEventListener("pointerdown", (event) => { canvas.setPointerCapture(event.pointerId); seek(event); });
  canvas.addEventListener("pointermove", (event) => { if (event.buttons) seek(event); });
  spans.forEach((span, i) => span.addEventListener("click", () => { audio.currentTime = clip.words[i].s; audio.play(); }));
  new ResizeObserver(draw).observe(canvas);
  update();
});
`;

/** The page. `intro` is HTML placed under the title. */
export function previewPage(title: string, clips: PreviewClip[], intro = ""): string {
  const transcript = (clip: PreviewClip) => {
    const turns = new Map<number, string>();
    clip.segments?.forEach(({ speaker, first_word }, i, all) => {
      if (speaker && speaker !== all[i - 1]?.speaker) turns.set(first_word, speaker);
    });
    return clip.words.map((w, i) => {
      const name = turns.get(i);
      const label = name ? `${i ? "<br>" : ""}<b>${escape(name)}</b> ` : "";
      return `${label}<span>${escape(w.w)}</span>`;
    }).join(" ");
  };
  const cards = clips.map(
    (clip) => `<article>
<h2>${escape(clip.title)}</h2>
<p class="about">${escape(clip.about)}</p>
<div class="player"><button aria-label="Play">&#9654;</button><canvas></canvas><span class="time"></span></div>
<p class="words">${transcript(clip)}</p>
${clip.cues.length ? `<ul class="cues">${clip.cues.map((c) => `<li>${escape(c.name)}: ${c.t.toFixed(2)} s</li>`).join("")}</ul>` : ""}
${clip.script ? `<details><summary>Script</summary><pre>${escape(clip.script)}</pre></details>` : ""}
<audio preload="metadata" src="${clip.src}"></audio>
</article>`,
  );
  const data = clips.map(({ duration, peaks, words, cues }) => ({ duration, peaks, words, cues }));
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>${STYLE}</style>
<main>
<h1>${escape(title)}</h1>
${intro ? `<div class="intro">${intro}</div>` : ""}
${cards.join("\n")}
</main>
<script type="application/json" id="clips">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>
<script>${SCRIPT}</script>
</html>
`;
}
