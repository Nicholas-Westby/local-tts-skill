# local-tts

A skill for Claude that turns a script into speech on your own machine: free, CPU only, no API key, and
TypeScript only (Node runs it directly; no Python, no build step). Claude gets a voice it can direct, the
time of every word, and a way to check its own audio without ears.

**Listen to the examples: <https://nicholas-westby.github.io/local-tts-skill/>** (waveforms, and every word
highlighted as it is spoken).

| Example | Made with | Audio |
|---|---|---|
| Excited explainer | `--persona excited-explainer` | [mp3](docs/audio/excited-explainer.mp3), 19 s |
| Confident presenter | `--persona confident-presenter` | [mp3](docs/audio/confident-presenter.mp3), 14 s |
| Calm narrator | `--persona calm-narrator` | [mp3](docs/audio/calm-narrator.mp3), 16 s |
| Warm storyteller | `--persona warm-storyteller` | [mp3](docs/audio/warm-storyteller.mp3), 22 s |
| Brisk announcer | `--persona brisk-announcer` | [mp3](docs/audio/brisk-announcer.mp3), 15 s |
| Narration timed to video | `{at:8.5}` marks in the script, each hit within 1 ms | [mp3](docs/audio/timed-to-video.mp3), 15 s |
| Two voices in one clip | `{voice:NAME}` in the script | [mp3](docs/audio/two-voices.mp3), 7 s |

The examples were chosen by measurement, not by ear: each passed the skill's own checks (a speech recogniser
heard every word, word times sit on the sound, loudness on target, the persona's delivery targets met), and
two models that predict how listeners rate speech (UTMOS, SCOREQ) put all seven between 4.0 and 4.6 out of
5, where robotic or damaged audio scores under 3.5. The assistant that built this cannot hear. The scripts are in [`examples/`](examples); `node examples/build.ts`
renders them again and rebuilds the page, which GitHub Pages serves from `docs/` on the main branch.

## What it does

- **Speech**: Kokoro-82M on ONNX Runtime. About 5 times faster than real time on four CPU threads, in 0.7 GB
  of memory for a single line and 1.15 GB for long scripts. An 8-bit model file is twice as fast in 0.5 to
  0.9 GB, but quality models rate its audio clearly lower, so it is a fallback.
- **Direction**: eight personas, 28 English voices, four sliders (pitch, pitch range, pace, sentence
  endings), and a tuner that finds settings for a delivery you describe in numbers.
- **Script markup**: exact pauses, emphasis, named cues, voice changes, pronunciation from phonemes.
- **Timing**: the start and end of every word, captions (SRT, VTT), cue sheets in seconds, timecode and
  frames, where any phrase is spoken (`captions.ts --find`), and `{at:12.5}` to make a passage start at a
  moment in a video.
- **Checking**: `check.ts` recognises the audio and compares it with the script, checks word times, pauses
  and levels, and measures the delivery. `preview.ts` builds a page for a person to listen.

## Install

Needs Node 22.18 or newer, 0.5 GB of disk and up to 1.2 GB of free memory. English only.

```bash
git clone https://github.com/Nicholas-Westby/local-tts-skill
cp -R local-tts-skill/local-tts ~/.claude/skills/      # or into a project's .claude/skills/
node ~/.claude/skills/local-tts/scripts/setup.ts       # once: two npm packages and the models, into ~/.cache/local-tts
```

Then ask Claude for a voiceover, narration timed to a video, subtitles, or a voice in some character.

## Use it directly

```bash
node local-tts/scripts/say.ts --text "Good morning. Here is the plan." --persona calm-narrator --out out/plan.wav
node local-tts/scripts/check.ts out/plan.wav        # words, timing, levels, delivery
node local-tts/scripts/captions.ts out/plan.wav --format srt --out out/plan.srt
node local-tts/scripts/preview.ts out/plan.wav      # out/plan.html: listen, with live captions
```

Every script answers `--help`. [`local-tts/SKILL.md`](local-tts/SKILL.md) is the manual Claude reads;
[`references/api.md`](local-tts/references/api.md) shows how to call the library from a program.

## How it was tested

- 25 automated tests: `npm install && npm test` (the ones that speak need `setup.ts` first).
- The text-to-phoneme code is a port of the Python original (misaki): 99.6% of 18,051 words come out
  identical. The pitch tracker matches Praat frame for frame on 58 clips (largest difference 0.06 Hz).
- Every persona met all of its delivery targets on five renders out of five.
- Fresh Claude agents that had only the skill folder did ten tasks with it, among them a voiceover with
  subtitles, narration fitted to moments in a video, a persona made to order, an ad of exactly 30 seconds
  and a server with 1 GB of memory. What they tripped over was fixed after each round; the last four tasks
  were held back until the skill was thought finished. 15 of 16 runs met every check on their output. The
  miss was a bug in `check.ts` (a spoken number that the recogniser wrote as "412"), fixed and run again.
- Without the skill, the same model also finished the two tasks it was given, with Python tools it found by
  itself. So the skill is not what makes such tasks possible: it made one three times faster (63 s against
  208 s) and the other slightly faster, and its output has the time of every word, a check that the audio
  says what the script says, and no Python environment.
- Five of the tasks are in [`local-tts/evals/`](local-tts/evals) in the layout `claude plugin eval` reads.
  That command starts billed model runs and has not been run on this repository.

## Limits

- Nothing here can judge how pleasant a voice is. Listen before you publish.
- English only. The best male voices are graded C+ by Kokoro's author; `say.ts --list` shows every grade.
- A recogniser sometimes mishears a correct word, and respells names it has never seen.

## Licence and credits

[MIT](LICENSE). The parts that come from misaki and Kokoro stay under their Apache-2.0 licence: the
text-to-phoneme code (`g2p.ts`), the files in `local-tts/assets/`, and the reference phonemes in
`tests/fixtures/`. [`local-tts/THIRD_PARTY_NOTICES.md`](local-tts/THIRD_PARTY_NOTICES.md) lists them, with
the licence of everything `setup.ts` downloads.

Built on:

- **[Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M)** by hexgrad (Apache-2.0): the speech model and
  every voice, itself built on StyleTTS 2 (Li et al.) and ISTFTNet (Kaneko et al.). The ONNX files are from
  [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) by thewh1teagle (MIT).
- **[misaki](https://github.com/hexgrad/misaki)** by hexgrad (Apache-2.0): the text-to-phoneme rules that
  `g2p.ts` ports to TypeScript, and the pronunciation dictionaries. The tokenizer follows the rules of
  [spaCy](https://github.com/explosion/spaCy) (MIT). Words outside the dictionaries are sounded out by
  [eSpeak NG](https://github.com/espeak-ng/espeak-ng) (GPL-3), through
  [phonemizer.js](https://github.com/xenova/phonemizer.js) by Xenova (Apache-2.0).
- **[Moonshine](https://github.com/moonshine-ai/moonshine)** base by Useful Sensors (MIT), as ONNX files
  from onnx-community: the recogniser behind `check.ts`. **[ONNX Runtime](https://onnxruntime.ai)** by
  Microsoft (MIT) runs both models.
- The pitch tracker implements Paul Boersma's autocorrelation method (1993) and was checked against
  [Praat](https://www.praat.org) (Boersma and Weenink), run through Parselmouth. Loudness follows
  ITU-R BS.1770.
- The examples were screened with UTMOS (Saeki et al., 2022) and SCOREQ (Ragano et al., 2024).

The models, dictionaries and npm packages are downloaded by `setup.ts`; none of them is stored here.
