---
name: local-tts
description: >-
  Free text to speech that runs on this machine (CPU only, no API key): turns a script into natural-sounding
  English narration or multi-speaker dialogue. Includes teaching and conversational pacing, selectable
  personas, pronunciation preflight, exact pauses, word times, speaker captions (VTT, SRT), video sync
  cues and automatic audio checks.
  Use it whenever the user wants text read aloud, a voiceover or narration for a video, demo, slide deck or
  podcast, an audio version of written text, speech in a particular tone or character, subtitles timed to
  speech, or narration that has to hit specific moments in a video, even if they never say "TTS".
license: MIT (LICENSE.txt); third-party notices in THIRD_PARTY_NOTICES.md
---

# Local text to speech

Kokoro-82M (Apache-2.0) on ONNX Runtime, driven by TypeScript that Node runs directly: no build step.
Needs Node 22.18 or newer, 0.5 GB of disk and 0.7 to 1.4 GB of free memory, depending on the length of the
script. English only, American and British.

Use `check.ts` to compare the recognised words, timing, levels and delivery. Recognition can miss a
wrong pronunciation. Give the listener the preview page to judge the sound.

Paths below are relative to this skill's folder. Every script prints its options with `--help`.

## Setup, once per machine

```bash
node scripts/setup.ts
```

Installs two npm packages and downloads the models (0.45 GB) into `~/.cache/local-tts` (`LOCAL_TTS_HOME`
overrides), then speaks a test sentence and recognises it. Allow it a few minutes: give the command a long
timeout or run it in the background. Running it again is harmless (two seconds when everything is there)
and continues an interrupted download. Run it again after updating the skill: a newer version may need one
more file, and `say.ts` stops with that instruction until it is there.

## Check the reading before a long take

For names, technical terms or dialogue, run preflight with the same voice, cast and pronunciation options
as the final take. Omit `--out` for a fast text scan without loading a neural model.

```bash
node scripts/preflight.ts --script lesson.txt --persona patient-teacher --out out/sample.wav
```

Review guessed words and alternate readings in context. With `--out`, preflight renders up to three
excerpts (34 words total), skips timeline padding and runs `check.ts`. See `sample.json` for all
findings, including words outside the sample, and `sample.check.json` for the audio checks. A pass
covers only the excerpt. Check the final WAV too.

For recurring names pass `--lexicon names.json` to both commands. Map exact written words to respellings
or phonemes, e.g. `{"Novalume":"Nova Loom","Zentra":"/zˈɛntɹə/"}`. An inline link wins for one
occurrence. Use a link for a multiword name.

## Make a clip

```bash
node scripts/say.ts --script intro.txt --persona confident-presenter --out out/intro.wav
node scripts/check.ts out/intro.wav       # exit 0 pass, 1 warnings, 2 failures
node scripts/preview.ts out/intro.wav     # out/intro.html: waveform and live captions, for a person to listen
```

`say.ts` writes the WAV (24 kHz mono, levelled to -16 LUFS) and `out/intro.json` with the time of every
word, cue and segment. `--text "..."` replaces `--script FILE` for a line or two.
To hit a duration, start from seconds x pace / 60 words (pace is in the table below; 180 for the default
voice), render, and scale the word count by wanted / actual: the first guess can be a fifth off, because
pace depends on how long the words and sentences are.

A script can be any length: give it to `say.ts` whole, not in pieces of your own. The model speaks about 90
words at a time, so a longer script is rendered in pieces that end where a paragraph or a sentence ends, and
the joins carry the pause that belongs there. Lay the script out the way it should sound:

- A blank line between paragraphs makes a longer pause there: 1.75 times the pause after a sentence, or
  `--paragraph-gap SECONDS`.
- A line break inside a paragraph is only wrapping and makes no pause.
- A heading or a list item on a line of its own is read as a sentence, full stop or not, with a pause after
  it (a sentence's: 0.4 s or more) and a caption of its own. A list needs no bullets: lines that stop short
  of the margin count, when each starts with a capital or a digit. For a longer beat between items, put a
  blank line between them.
- One sentence of more than about 90 words cannot be said in one piece. It is cut at a clause or a comma, and
  a note says after which words; put a full stop into that sentence and render again.
- A full stop after an abbreviation or a lone capital ends the sentence only where a new one plainly
  starts: "Dr. Lee", "Dec. 2" and "9 a.m. Monday" go on; "opens at 9 a.m. Tours leave" and "plan B. Then it
  rained" end. Where the next word could be a name ("form an X. Slide the hook") the engine reads on
  without a pause. The `--phonemes` listing shows where sentences end: reword an ending it misses.

## Voice and delivery

| `--persona` | Who | Voice | Words a minute |
|---|---|---|---|
| `patient-teacher` | a lesson with thinking time after questions | af_heart + af_bella | 157 |
| `curious-host` | an interview with lively questions and quick replies | am_michael + am_fenrir | 197 |
| `documentary-guide` | a measured walk through a scene | bf_emma (British) | 171 |
| `excited-explainer` | an excited, upbeat man giving an overview of something technical | am_fenrir, wider intonation | 197 |
| `excited-explainer-michael` | the same on a second voice | am_michael | 197 |
| `confident-presenter` | a confident woman introducing a product | af_heart, lower, falling endings | 176 |
| `confident-presenter-sarah` | the same on a second voice | af_sarah | 178 |
| `calm-narrator` | a calm narrator setting a scene | bm_george (British), long pauses | 138 |
| `warm-storyteller` | a bedtime story, or any warm, unhurried read | af_sarah, slowed, long pauses | 141 |
| `warm-storyteller-kore` | the same on a second voice | af_kore | 138 |
| `brisk-announcer` | a service update read briskly | bm_fable (British) | 205 |

No voice asked for: pick the persona that fits the content, or leave `--persona` out for the default voice.
The voice sets the accent, whatever the script's spelling: for British English take a British one
(`calm-narrator`, `brisk-announcer`, or `--voice bf_emma` with any persona or with none), and say which
accent you chose.
The rates above are examples. Each persona has targets for pitch, range, pace, pauses or sentence endings. `check.ts` scores a persona's clip against its targets; a
`MISS` is information, not a failure, and does not change the exit status. On a script of fewer than five
sentences the measurements are noisy, so trust the settings there, not a narrow miss.

An explicit option wins over the persona's value. Beyond the presets:

- `--voice NAME`: 28 English voices, named by accent and gender (`af_` American female, `bm_` British
  male). `node scripts/say.ts --list` prints each with Kokoro's own grade of its training data and its
  measured pitch, pitch range, pace and sentence endings. `af_heart` (the default) is graded A, `af_bella`
  A-; the best male voices are C+.
- Sliders on any voice: `--voice "timbre=am_michael;pitch=+0.5;range=+2;pace=+1;fall=-1"`. One step is
  about 3.8 semitones of pitch, 1.3 st of pitch range, 19 words a minute, 0.7 st lower sentence endings.
  Speech stayed intelligible within pitch ±2, range -4 to +6, pace ±4, fall ±4.
- For lessons choose `patient-teacher` or add `--pacing teaching` to any voice. Dense sentences slow
  down and questions get a longer pause. Use `--pacing conversational` for lighter transitions or
  `--pacing steady` to turn off automatic variation. Explicit speeds and pauses take priority.
- `--speed 1.1` multiplies the speaking rate (0.8 to 1.3), a persona's too. `--split-sentences --gap 0.8`
  puts the same silence after every sentence.
- A persona that is not in the table: describe it in numbers and let `tune.ts` find the settings. It
  renders, measures and adjusts for a few rounds, then writes the best clip.

  ```bash
  node scripts/tune.ts --targets "pitch=85..110,range<=10,pace=110..135,pauses>=0.8,fall<=-1" --gender m \
      --script sample.txt --out out/captain.wav
  node scripts/say.ts --persona out/captain.json --text "Any other line." --out out/line.wav
  ```

  Targets: `pitch` in Hz, `range` (5th to 95th percentile of pitch) in semitones, `pace` in words per
  minute counting pauses, `pauses` (mean pause) in seconds, `fall` (pitch at sentence ends against the
  sentence, negative = falling) in semitones. Excited reads as higher pitch, wide range, fast. Confident:
  lower pitch, endings that fall, steady pace. Calm: narrow range, slow, long pauses. For scale: before
  any slider the better male voices sit at 105 to 140 Hz and the female ones at 145 to 205; the personas
  above ask for a range under 9 st when calm and over 14 when excited, a pace under 160 when slow and
  over 190 when fast, pauses of 0.5 s or more, and endings of -2.5 st or lower when decided (`--list`
  shows every persona's targets). The tuner picks among all voices: `--gender m` or
  `--voice am_michael,am_fenrir` narrows it, and say which accent it chose. Tune on five sentences or
  more: for a shorter line, write a longer sample in the same style, tune on that, then speak the line
  with `--persona`. The `.json` next to a solo clip works as a `--persona`: it carries the voice, speed and
  gaps, and the targets `check.ts` scores against. Keep a copy of one you mean to reuse.

## Dialogue

Start each turn on a new line with a name, e.g. `Sam: Why does that work?` then `Ada: Try it again.`

```bash
node scripts/say.ts --script talk.txt --cast Sam=curious-host,Ada=patient-teacher --out out/talk.wav
```

For individual settings use `--cast cast.json`, e.g.
`{"Sam":"curious-host","Ada":{"persona":"patient-teacher","speed":0.96,"gap":0.6}}`.
Each speaker takes a persona or voice plus optional speed, gap and pacing. Inline voice and speed
overrides end at the next turn. Reuse the cast with `--cast out/talk.json`. Captions include names by
default (`--no-speakers` hides them). Speaker labels take no time in the audio.

## Script markup

| Write | Effect |
|---|---|
| `{pause:0.6}` | exactly 0.6 s of silence (at the very end: pads the clip) |
| `{break}` | the clip's gap (`--gap`: 0.3 s, or the persona's own) |
| `{cue:NAME}` | names the next word; its time lands in the JSON and in `captions.ts` |
| `{at:12.5}` | the next word starts 12.5 s into the audio, and is listed as a cue by itself (`{cue:NAME}` after it adds a name) |
| `{emph}` | lifts the next word by 3 dB |
| `{speed:1.15}` `{voice:am_puck}` | from here on (`{speed}` or `{voice}` alone resets). `{voice}` takes a name or a slider string; one at each change of speaker makes a dialogue |
| `[Kokoro](/kˈOkəɹO/)` | pronounce a word from phonemes; captions and word times keep the word |
| `[GIF](=jif)` | say other words in place of this text; captions and word times keep the text |

Inside a sentence, punctuation is the lever: commas and full stops make the pauses, an exclamation mark
lifts the energy, short sentences sound decisive. Emotion tags and SSML do nothing; delivery comes from the
voice, the sliders and the text.

## Pronunciation

Under each clip `say.ts` lists the words it could not be sure of. You know what the script means and the
engine does not, so read these lines before you hand the clip over:

```
  not in the pronunciation dictionary, so guessed: Novalume. If one sounds wrong, spell it as [word](/phonemes/).
  names from the second dictionary, which has a few in a hundred wrong: Achterberg /ˈæktəɹbəɹɡ/. Check the ones that matter.
  in capitals and in no dictionary, so spelled letter by letter: XHTML. If one is said as a word, write how it is said: [XHTML](=the words).
  words with two readings, as chosen from the words around them. Check each against the meaning:
    lives        verb /lˈɪvz/ in "Thomas's brother lives in Leeds."; for the other reading (noun) write [lives](/lˈIvz/)
```

- **Words with two readings**: "lives", "read", "lead", "close", "record", "use" and some 650 more. On
  scripts it had never seen, 19 choices in 20 were right, so a script of a few thousand words holds a wrong
  one. `check.ts` does not find it: the recogniser writes "lives" for either reading. Where a line does not
  fit the meaning, paste its link into the script. Look at every "read" of a script written in the present.
  It is "reed" in a command ("Finally, read its summary."), after "to", "will" or "did", and where the
  sentences say what you do ("You read its summary and merge the branch."). A sentence like "You read its
  summary." on its own is the past as readily as the present, and comes out as "red": the link on its line,
  `[read](/ɹˈid/)`, makes it "reed".
- **Guessed words** are names and coinages that no dictionary here has, sounded out from the spelling.
  For a name the guess is often wrong: four in ten of the given names it had to guess ("Jaden" as "JAD-en";
  about a thousand common ones have been read and corrected) and a third of 32 small British places
  ("Bamburgh" as "bam-BURG"). Read a guessed name's sounds before you trust it.
- **Names from the second dictionary** come with their sounds (`references/phonemes.md` reads them), because
  that dictionary has a few names in a hundred wrong. Names from the main dictionary and the hand-checked
  list ("Los Angeles", "Siobhan", "Nguyen") are not listed. A person may say their own name another way, so
  mention how you had a name said.
- **Acronyms and technical terms** that are said as words are said that way however they are capitalised:
  "JSON", "README", "YAML", "nginx", "macOS", "stdout" as "standard out" and over 180 more are in a
  hand-checked list, and a file name is read from it too ("config.json", "README.md"). A word in capitals
  that no dictionary has is spelled if it is short or cannot be said as written ("XHTML", "IHOP"), and
  guessed as a word if it has five letters or more and can be said ("NOVALUME", "CONCACAF"). That rule is
  right for most such words and wrong for some, so both kinds are listed under the clip. Letters that were
  guessed as a word: write them apart, `[UNECE](=U N E C E)`. A word that was spelled: write how it
  sounds, `[IHOP](=eye hop)`. In a compound, letters are a word of their own: "CI-green" is said as "CI
  green" and "API_KEY" as "API key", and each still counts as one word in the timings and captions.
- **Text that is not words** is turned into words where its form or its neighbours leave no doubt: times,
  dates, ranges, units, money, phone numbers, abbreviations, addresses ("12:05", "pages 3-7", "5 km",
  "Dec. 2", "418 Maple St., Austin, TX 78701"). A state without a postal code is read out only where the
  clause ends after it ("in Austin, TX."), because "CT" and "AR" are other things too.

`node scripts/say.ts --script intro.txt --phonemes` prints every word with its sounds without rendering;
`chosen:`, `guessed:`, `second dictionary:`, `spelled out:` and `read as:` mark the five cases, and a blank
line is where a sentence ends. Give it the whole script and the clip's `--persona` or `--voice`: a reading
can depend on the lines around the word, and British voices have their own sounds (and say "two thousand
and nine"). Two links change what is said, and captions and word times keep the text as written with both:
`[text](=plain words)` when other words say it right (`[GIF](=jif)`, `[v2](=version two)`),
`[word](/phonemes/)` for the sounds themselves (`references/phonemes.md`).

## Timing to video

The JSON next to each WAV has the time of every word, in seconds from the start of the audio:

```json
{ "duration_s": 14.6,
  "words": [{ "w": "Meet", "s": 0.105, "e": 0.38 }, { "w": "Sundial.", "s": 0.43, "e": 0.93 }],
  "cues": [{ "name": "logo", "word": 1, "t": 0.43 }] }
```

Starts after a pause sit on the sound itself (within about 10 ms); starts inside a phrase come from the model
and are good to about one video frame.

- Narration first, video cut to it: put `{cue:NAME}` before the words that matter, then
  `node scripts/captions.ts out/intro.wav --fps 30` prints each cue as seconds, timecode and frame.
- Video first, narration fitted to it: start each passage with `{at:SECONDS}`. `say.ts` places the passage so
  its first word starts there, and prints where it starts and ends, the miss in ms and the time to spare
  before the next mark. A passage too long for its window is spoken faster, up to `--max-speed 1.3`; past
  that the line says `DOES NOT FIT`: shorten the text or move the mark. `--duration 32` pads the end with
  silence so the file is exactly as long as the video, and prints where the speech ends.
- Captions: `node scripts/captions.ts out/intro.wav --format srt --out out/intro.srt` (`vtt`, `csv`, `json`
  too). One caption per sentence, heading or list item; one longer than `--chars 42` is divided at a comma
  or before a word such as "and" or "at", into parts of about even length, and a name, a title with its name
  and a number with its unit stay on one line. Read the result: it cannot know that "fire notice" is one
  thing. The file is plain text: move a word to the next caption by hand where that reads better
  (`preview.ts` shows its own division, not an edited file). A `{break}` or a pause under 0.7 s inside a
  sentence does not start a new caption.
- Where is something said: `node scripts/captions.ts out/intro.wav --find "desk lamp" --fps 24`.

Times refer to the WAV. If the delivery format is MP3 or AAC, cut the video against the WAV: lossy encoders
add 25 to 50 ms at the start that some players do not remove.

## When check.ts complains

| Line | Meaning and fix |
|---|---|
| `words`: "X" heard as "Y" | The engine said something else, or the recogniser misheard; the `heard` line under it is the whole transcript. `say.ts --text "X" --phonemes` prints the sounds X is given (`references/phonemes.md` reads them, and says how to change them). Wrong sounds: respell the word or give it phonemes, and render again. Right sounds: most likely the recogniser, so leave the script alone and tell the person which word to listen to, and when. Never change phonemes only to make the recogniser agree. |
| `words`: written differently but sounding alike | The recogniser spelled a word its own way ("HydraLoop" as "HydroLoop"): usual for names it has never seen, and not counted as a difference. Name the word when you hand the clip over. |
| `word times` | The JSON does not belong to this WAV (the audio was edited or re-encoded). Render again. |
| `pauses` | The silence measured at a `{pause}` differs from what was asked: the word before it trails off quietly, or carries on into the pause. Word times are still right; change the `{pause}` value if the gap itself matters. |
| `phrasing` | A silence of 0.6 s or more where the script has no punctuation: longer than a voice pauses by itself, so a phrase is broken in two, and rendering again gives the same. After an abbreviation, the engine took it for the end of a sentence: write the word out (`[St.](=Saint)`). Anywhere else, put a comma or a full stop at that place. |
| `stalls`, `speech rate` | Audio missing, looping or stalled. Split or reword the sentence where it happens: rendering again gives the same audio. |
| `loudness`, `clipping` | The clip was made with `--no-master`, or it comes from somewhere else. Render it without that flag. |
| a target `MISS` | Two renders of the same settings differ a little (sentence endings by up to 0.5 st). Render again, nudge the slider that owns the measurement, or run `tune.ts`. Pace counts pauses: a script of short sentences or added `{pause}`s reads slower than the target, and that is the script, not the voice. With `{at:T}` marks, pace and pauses are not scored: the marks set them. |

`check.ts any.wav --text "..."` checks speech from any source against a text: there is no script to fix
then, so report each difference with the transcript and ask for a listen at those words. `--persona NAME`
or `--targets "..."` scores against other targets, and then a miss gives exit status 1.

## Worth knowing

- Cost on four CPU threads: 5 times faster than real time. Peak memory follows the script: 0.7 GB for one
  line, 1.0 GB for 20 seconds, 1.2 to 1.4 GB for a minute or more (slow voices take the most), where it stops
  growing. `check.ts` takes 0.4 to 0.6 GB and `tune.ts` 1.2 GB; `say.ts` and `check.ts` print their own peak.
  `--threads N` (default: the machine's cores, up to 4) changes speed, not memory.
- Under 1 GB: render a long script as several clips of a sentence or two (0.7 to 0.8 GB each), one command
  after another. The other way is the 8-bit model (`setup.ts --int8` once, then `--precision int8`): twice as
  fast, and 0.5, 0.75 and 0.9 GB for the three cases above. But two models that predict how natural speech
  sounds rate its audio clearly lower (3.2 to 4.2 out of 5 against 4.5; under 3.5 is where robotic audio
  sits), and delivery shifts a little. Use it when memory or time forces it, and say so.
- Two renders of the same script are not identical: the model adds noise. Word times move by up to 30 ms.
- MP3 or AAC: `ffmpeg -i clip.wav -b:a 96k clip.mp3`. ffmpeg is not part of this skill; if it is missing,
  hand over the WAV and say so.
- To build this into a program instead of calling the scripts, see `references/api.md`.
- Licences: this skill is MIT, and Kokoro and its voices are Apache-2.0, so commercial use is fine. Words
  outside the dictionaries are sounded out by espeak-ng (GPL-3) through the `phonemizer` package; names come
  from CMUdict (BSD-style); the recogniser is Moonshine (MIT). `THIRD_PARTY_NOTICES.md` credits everything
  the skill is built on.
