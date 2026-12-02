# Third-party notices

The skill's own code and text are MIT-licensed: `LICENSE.txt`. The files in the first table come from other
people's work and keep that work's licence. Nothing in the second table is in this folder:
`scripts/setup.ts` downloads it.

## In this folder

| File | What it is | Licence |
|---|---|---|
| `scripts/lib/g2p.ts` | A TypeScript port of the English text-to-phoneme code of [misaki](https://github.com/hexgrad/misaki) 0.9.4, by hexgrad (`misaki/en.py`, and `EspeakFallback` in `misaki/espeak.py`). The file's header lists what was changed. | Apache-2.0: `licenses/Apache-2.0.txt` |
| the tokenizer in `g2p.ts` | Reproduces the English tokenizer rules of [spaCy](https://github.com/explosion/spaCy), by Explosion, which misaki relies on: punctuation rules, unit suffixes, abbreviations. | MIT: `licenses/spaCy-MIT.txt` |
| `assets/vocab.json` | The phoneme table of [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M), by hexgrad, copied from its `config.json`. | Apache-2.0 |
| `assets/voices.json` | Kokoro-82M's English voices with the grades its author gives them in `VOICES.md`. Pitch and pace were measured here. | Apache-2.0 |
| `assets/sliders.f16`, `assets/sliders.json` | Slider directions, fitted here to the voice vectors of Kokoro-82M's 28 English voices. | Apache-2.0 |

`references/phonemes.md` was written here. The phoneme set it describes is misaki's, whose own description
is `EN_PHONES.md` in the misaki repository.

## Downloaded by `scripts/setup.ts`

| What | By | Licence |
|---|---|---|
| The speech model and its voices: [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) | hexgrad. Built on StyleTTS 2 (Li et al., 2023) and ISTFTNet (Kaneko et al., 2022). The ONNX files and the voices file are from [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx), by thewh1teagle. | Apache-2.0 (kokoro-onnx: MIT) |
| The pronunciation dictionaries of [misaki](https://github.com/hexgrad/misaki) | hexgrad | Apache-2.0 |
| The speech recogniser: [Moonshine](https://github.com/moonshine-ai/moonshine) base | Useful Sensors / Moonshine AI (Jeffries et al., 2024). The ONNX files are from [onnx-community](https://huggingface.co/onnx-community/moonshine-base-ONNX). | MIT |
| `onnxruntime-node`: [ONNX Runtime](https://github.com/microsoft/onnxruntime) | Microsoft | MIT |
| `phonemizer`: [phonemizer.js](https://github.com/xenova/phonemizer.js) | Xenova. It contains [eSpeak NG](https://github.com/espeak-ng/espeak-ng) compiled to WebAssembly, which sounds out the words the dictionaries do not have. | Apache-2.0; eSpeak NG is GPL-3.0-or-later |

## Methods

- Pitch (`scripts/lib/prosody.ts`): the autocorrelation method of Paul Boersma, "Accurate short-term
  analysis of the fundamental frequency and the harmonics-to-noise ratio of a sampled sound" (1993), with
  the default settings of [Praat](https://www.praat.org) (Boersma and Weenink). An independent
  implementation of the published method, checked against Praat's output.
- Loudness (`scripts/lib/master.ts`): ITU-R BS.1770.
- Numbers are spelled the way [num2words](https://github.com/savoirfairelinux/num2words) spells them, which
  is what misaki uses. The code was written here and takes none of num2words.
