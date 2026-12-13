# local-tts

A skill for Claude that turns a script into speech on your own machine: free, CPU only, no API key, and
TypeScript only (Node runs it directly; no Python, no build step). Claude gets a voice it can direct, the
time of every word, and a way to check its own audio without ears.

**Listen to the examples: <https://nicholas-westby.github.io/local-tts-skill/>** (waveforms, and every word
highlighted as it is spoken).

| Example | Made with | Audio |
|---|---|---|
| Patient teacher | `--persona patient-teacher` | [mp3](docs/audio/patient-teacher.mp3), 20 s |
| Curious host | `--persona curious-host` | [mp3](docs/audio/curious-host.mp3), 13 s |
| Documentary guide | `--persona documentary-guide` | [mp3](docs/audio/documentary-guide.mp3), 14 s |
| A conversation about keys | `--cast Sam=curious-host,Ada=patient-teacher` | [mp3](docs/audio/conversation.mp3), 19 s |
| Excited explainer | `--persona excited-explainer` | [mp3](docs/audio/excited-explainer.mp3), 19 s |
| Confident presenter | `--persona confident-presenter` | [mp3](docs/audio/confident-presenter.mp3), 14 s |
| Calm narrator | `--persona calm-narrator` | [mp3](docs/audio/calm-narrator.mp3), 16 s |
| Warm storyteller | `--persona warm-storyteller` | [mp3](docs/audio/warm-storyteller.mp3), 22 s |
| Brisk announcer | `--persona brisk-announcer` | [mp3](docs/audio/brisk-announcer.mp3), 15 s |
| Narration timed to video | `{at:8.5}` marks in the script, each hit within 1 ms | [mp3](docs/audio/timed-to-video.mp3), 15 s |
| Two voices in one clip | `{voice:NAME}` in the script | [mp3](docs/audio/two-voices.mp3), 7 s |

All eleven examples passed the local checks for recognised words, timing and loudness. Each solo persona
also met its delivery targets on the example. Two models that predict how listeners rate speech (UTMOS
and SCOREQ) scored the original seven examples between 4.0 and 4.6 out of 5. Listen to judge the voices
for yourself. The scripts are in [`examples/`](examples). Run `node examples/build.ts` to render missing
takes and rebuild the page served by GitHub Pages from `docs/` on the main branch.

## What it does

- **Speech**: Kokoro-82M on ONNX Runtime. About 5 times faster than real time on four CPU threads, in 0.7 GB
  of memory for a single line and 1.2 to 1.4 GB for long scripts. An 8-bit model file is twice as fast in 0.5 to
  0.9 GB, but quality models rate its audio clearly lower, so it is a fallback.
- **Direction**: eleven personas, 28 English voices, four sliders (pitch, pitch range, pace, sentence
  endings), and a tuner that finds settings for a delivery you describe in numbers.
- **Dialogue** uses a cast of named speakers. Each keeps their own voice, speed and phrasing. Speaker names
  appear in captions and the preview, and stay out of the audio.
- **Preflight** checks pronunciation choices across the script. Optionally render and check a short sample
  of the trickiest lines before committing to a long take.
- **Script markup**: exact pauses, emphasis, named cues, voice changes, pronunciation from phonemes or
  from other words.
- **Long scripts**: a script of any length is spoken in pieces that end where a paragraph or a sentence ends,
  with a longer pause between paragraphs; a heading or a list item (with or without a bullet) is read as a
  sentence, with a pause after it.
- **Pronunciation**: names from a second dictionary (CMUdict), listed after each clip with their sounds for
  checking, and from a hand-corrected list ("Los Angeles", "Siobhan", "Mejia"); acronyms and technical terms
  said the way they are spoken ("JSON" not as the name Jason, "README" as "read me", "nginx", "macOS"),
  whatever their capitals, and letters said as a word of their own in a compound ("CI-green", "AI-powered");
  words with two readings ("lives", "read", "lead", "record") chosen from the
  sentence, each choice listed with the link that says the other one; times, dates, ranges, units, money and
  abbreviations read as words; text in capitals read as words, not letters.
- **Timing**: the start and end of every word, captions (SRT, VTT), cue sheets in seconds, timecode and
  frames, where any phrase is spoken (`captions.ts --find`), and `{at:12.5}` to make a passage start at a
  moment in a video.
- **Checking**: `check.ts` recognises the audio and compares it with the script, checks word times, pauses
  and levels, and measures the delivery. `preview.ts` builds a page for a person to listen.

## Install

Needs Node 22.18 or newer, 0.5 GB of disk and up to 1.4 GB of free memory. English only.

```bash
git clone https://github.com/Nicholas-Westby/local-tts-skill
cp -R local-tts-skill/local-tts ~/.claude/skills/      # or into a project's .claude/skills/
node ~/.claude/skills/local-tts/scripts/setup.ts       # once: two npm packages and the models, into ~/.cache/local-tts
```

Then ask Claude for a voiceover, narration timed to a video, subtitles, or a voice in some character.

To update: pull, copy the folder again, and run `setup.ts` once more (this version reads one more
dictionary, a 4 MB download).

## Use it directly

```bash
node local-tts/scripts/say.ts --text "Good morning. Here is the plan." --persona calm-narrator --out out/plan.wav
node local-tts/scripts/check.ts out/plan.wav        # words, timing, levels, delivery
node local-tts/scripts/captions.ts out/plan.wav --format srt --out out/plan.srt
node local-tts/scripts/preview.ts out/plan.wav      # out/plan.html: listen, with live captions
```

### Check a lesson before recording

```bash
node local-tts/scripts/preflight.ts --script examples/patient-teacher.txt --persona patient-teacher --out out/sample.wav
```

Omit `--out` for a text-only scan without loading either neural model. With `--out`, preflight selects up
to 34 words in context, writes the full findings to `out/sample.json` and checks the excerpt against the
script in `out/sample.check.json`. Review the alternatives for words such as “lead” and “read” even on
a pass. A recogniser can spell either pronunciation the same way.

For a recurring name, save a JSON file such as `{"Novalume": "Nova Loom"}` and give both `preflight.ts` and
`say.ts` the same `--lexicon names.json`. A local `[Novalume](=Nova Bloom)` takes precedence. Captions
keep the written name. Use `--pacing teaching` with any voice to slow down dense sentences and leave
more time after questions. The `patient-teacher` preset includes this automatically.

### Record a conversation

```bash
node local-tts/scripts/say.ts --script examples/conversation.txt --cast Sam=curious-host,Ada=patient-teacher --out out/talk.wav
node local-tts/scripts/check.ts out/talk.wav
node local-tts/scripts/captions.ts out/talk.wav --format vtt --out out/talk.vtt
```

Start turns with `Sam:` and `Ada:` on new lines. For individual control use `--cast cast.json` with
`{"Sam":"curious-host","Ada":{"persona":"patient-teacher","speed":0.95,"gap":0.6}}`.
Save the cast for the next episode or reuse `--cast out/talk.json`. The same cast works in preflight.

Every script answers `--help`. [`local-tts/SKILL.md`](local-tts/SKILL.md) is the manual Claude reads;
[`references/api.md`](local-tts/references/api.md) shows how to call the library from a program.

## How it was tested

- Run `npm install && npm test` after `setup.ts`. Tests cover both English accents, cast and caption alignment,
  preflight sampling, timing, voice balance and the full synthesis and recognition pipeline.
- The text-to-phoneme code is a port of the Python original (misaki): with the additions below switched
  off, 99.65% of 18,051 words come out identical. The pitch tracker matches Praat frame for frame on 58
  clips (largest difference 0.06 Hz).
- Words with two readings: two agents wrote 300 short scripts without knowing what they were for, and a
  third labelled the 292 such words in them. Nobody opened the scripts until the model was final. The model in
  that evaluation read 95.2% of them right, the first release 87.7%, the Python original with its part-of-speech
  tagger 92.8%. Twelve of the fourteen misses were in software tutorials, sports recaps, product explainers
  and craft how-tos: a command on its own ("Export, and you're ready"), "a lead of six minutes". An earlier
  test of the same kind gave 94.5%. That is why every choice is listed for Claude to check.
- Other text: of 293 test lines that the first release read wrong or doubtfully (units, times, ranges,
  abbreviations, capitals, full stops after short words), 225 are read right now and none is worse.
  Addresses came later and have only their own test cases: "at 418 Maple St., Schenectady, NY 12305" (four
  eighteen, street, the state, the code digit by digit), "Hwy.", "Ft. Worth", "40 N. Main St.", British
  postcodes ("SE1 7AT" was "seven at") and phone numbers ("0800 111 999" was "one hundred eleven"). Over
  the 23,810 texts of the test sets these rules changed 11 readings, all of them such phone numbers.
- Names: CMUdict has mistakes of its own ("Imogen" with a hard g, "Marcie" with a k, "de" as "dee"). It was
  compared with the letter-to-sound guesser on 6,782 given names, 6,000 surnames and 28,585 common words; of
  the 646 words where the two differ in their consonants, the 115 that CMUdict has wrong are corrected by
  hand (1.6% of the names it answers in those lists). A second pass read, vowels and stress too, the 420
  words it answers most often in 350,000 words of test text and every word whose sounds changed since the
  first release: 35 more corrections, and a plural or possessive now follows the main dictionary's word
  ("venues", "Beth's"). For British voices, 950 British and Irish place names and surnames were read by the
  first release and by this version. CMUdict is American and had made some worse than the first release's
  guess ("Buckingham" with the "ham" of Alabama, "Banbury" with "berry", "Murray" with the vowel of "fur"):
  rules in the conversion now turn those endings and vowels into British ones, and 136 names are in the hand
  table, most of them wrong in the first release too ("Milngavie", "Alnwick", "Whitechapel"). A British
  place outside that list is still a risk: of 32 Northumberland names tried afterwards, 10 were wrong
  ("Bamburgh" as "bam-BURG"; corrected since). Rarer names from CMUdict will be wrong at a few in a hundred,
  which is why guessed words and the names CMUdict supplies are listed after each clip.
- Given names that no dictionary has are guessed from the spelling, and the guess is often wrong ("Jaden" as
  "JAD-en", "Kaitlin" as "KITE-lin", "Mya" and "Khloe" spelled out as letters, "Roisin" as "ROY-sin"). The US
  baby-name tables used here list the 1,000 commonest names of each sex for each year to 2008; of the births
  they list from 1970 on, 5.2% carry a guessed name. The 700 commonest of those names (92% of those births)
  were read: 321 were judged wrong and are in the hand table now. So are 97 of the 287 guessed names in a
  list of 728 that became common after 2008 (written from memory), and 67 entries for Irish, Welsh, Scottish
  and other given names. 664 rarer names of the tables were not read: at the same rate, about one listed
  birth in 600 still has a name that is guessed wrong. An entry takes a name off the "guessed" list under a
  clip, so only names whose usual pronunciation is not in doubt were entered. Of the 6,000 most frequent US
  surnames only seven are guessed.
- Acronyms and technical terms: until this version "README" and "YAML" in capitals were spelled letter by
  letter, "config.json" was said with the name Jason, "macOS" as "mack-oss" and "AES-256" as "eyes two
  fifty-six". The hand-checked table now contains 188 terms ("JSON", "nginx", "LDAP", "stdout" as "standard
  out"), for any capitals and for file names. A word in capitals that no dictionary has was always spelled;
  one of five letters or more that can be said as written now goes to the guesser. "Can be said" is a test
  of the word's letter groups against those of the dictionary's words: it passes 106 of the dictionary's
  own 119 acronyms of that length that are said as words. In 39,778 test texts (512,000 words: sentences
  from Wikipedia and Tatoeba, and scripts written for the tests) the rule changes 45 words, nearly all of
  them in the Wikipedia sentences. Read one by one, 42 are said as words ("CONCACAF", "ICANN", "GEDCOM",
  "HAARP") and three are part letters or a numeral ("CIELAB", "CIELUV", "COPII"). The risk is an initialism
  that happens to be sayable. Of 64 with five letters or more written from memory ("XHTML", "RDBMS",
  "UNHCR", "LGBTQ"), 49 cannot be said and stay letters, and the guesser spells one itself; six are "US"
  and an agency's three letters ("USPTO"), which a rule now spells; eight came out as words ("AFAIK" as
  "a-fake", "ICCID") and are in the table now. Others like them remain. A word of four letters is still
  spelled, because a well-known initialism said as a word ("UCLA", "YMCA") is the worse mistake; of the 58
  in those texts that can be said, 27 are words ("FISA", "IHOP"), 16 are letters and 15 could not be
  placed. So every word in capitals that was guessed, or spelled without a dictionary to say so, is listed
  under the clip with the link that corrects it. Nothing else in those texts changed but 17 words from the
  table ("gzip", "config", "IPsec") and the "the" or "to" before a changed word. A phoneme recogniser heard
  the table's reading, not the old one, for all 28 such words in 12 clips from four voices. One of its
  findings changed the table: British voices reduced the second vowel of "JSON" until it was marked.
- "nobody", "CI-green" and "read" sounded wrong in one tutorial, each for a reason that reaches further. The
  American dictionary gives "nobody" and "anybody" the full vowel of "body" with a stress of its own, as in
  "antibody", where "somebody" and "everybody" have the weak one. In two tutorial sentences from two
  American voices that vowel lasted 50 to 100 ms, and a phoneme recogniser took three of the four takes for
  the full-vowel form; with the weak vowel it lasts 25 ms and all four fit the weak form. British voices had
  the same in "anybody" only. A hyphenated compound was run into one word with the stress taken off its
  lighter parts, which hurries an acronym: in the default voice "CI-green" took 450 ms and takes 600 to 675
  ms now, as "CI green" does, and in takes of "AI-powered", "LLM-generated" and "HTTP-only" the recogniser
  had lost a letter. A compound with an acronym that is said as letters is now said as separate words
  ("US-based", "X-API-Key", "API_KEY"); "JSON-encoded", "well-known", "T-shirt" and "DJ-ing" are as before.
  "read" was the past in "Finally, read its summary." and in "You read its summary and merge the branch."
  Rules now decide a command, a helper verb before the subject ("Did you read", "Have you ever read"), "All
  you do is read", "had us read", and a course of action told to "you". In 203,000 texts (7.0 million words:
  the test sets, 99,691 paragraphs of old books and 83,842 Tatoeba sentences) all this changes 8,494 words
  for American voices and nothing else: 8,070 are "nobody" or "anybody", 334 are compounds and 90 are
  "read". The 239 different compounds and the 90 were read one by one. No compound is worse, and all 90 are
  right now: 39 became the present, 51 the past (47 of them questions like "Have you ever read ...?"). The
  164 labelled "read" of the test sets are as they were, 159 of them right. The rule for "you" was also
  tried on the 10,352 places in those texts where "you" is followed by another verb that shows its tense,
  with "read" put in the verb's place: it spoke 93 times, and 92 times the verb was in the present. What is
  left: "You read its summary." with nothing beside it is the past as readily as the present, and is read as
  the past. Of 400 sentences in the present written to try this ("In the morning, you read the log."), 113
  came out as the past before and 67 do now.
- Long scripts: in a 434-word script the first release left a full second of silence in the middle of a
  phrase. The longest there is now the model's own 0.4 s (0.54 s in any clip measured, with the slowest
  voice), paragraph pauses are within 25 ms of what was asked, and `check.ts` warns about any silence of
  0.6 s or more where the script has no punctuation.
- Sentence pauses: the original three presets with fixed sentence gaps were tested separately. In the 600 scripts above the first release
  would have put 23 of those pauses inside a sentence (after "Mr.", "St.", an initial, "4 p.m." before
  "Saturday"), and subtitles broke there too. This version puts none there, agrees with the old rule on the
  other 6,258 sentence ends, and misses two ("form an X. Slide your hook").
- In the original evaluation, each of the eight presets met its delivery targets on five renders out of
  five. The new teacher, host and guide samples measured 157, 197 and 171 words per minute respectively.
  Measurements depend on the script and vary slightly between renders.
- Fresh Claude agents that had only the skill folder did ten tasks with it, among them a voiceover with
  subtitles, narration fitted to moments in a video, a persona made to order, an ad of exactly 30 seconds
  and a server with 1 GB of memory. What they tripped over was fixed after each round; the last four tasks
  were held back until the skill was thought finished. 15 of 16 runs met every check on their output. The
  miss was a bug in `check.ts` (a spoken number that the recogniser wrote as "412"), fixed and run again.
- For this version six more fresh agents each narrated a script of 170 to 330 words and made subtitles for
  it; the last four took two and a half to three and a half minutes each. In the last five scripts the
  chooser had 48 of its 51 choices between two readings right, and no pause fell inside a sentence. From the
  lists printed with the clip the agents corrected the three wrong choices (a past-tense "read", "shift
  lead" as the metal, "the families we serve live within a mile") and, in the last three scripts, every
  guessed name whose listed sounds were wrong, three of them left wrong on purpose. What they tripped over
  was corrected each time: pauses after "Dr." and "Dec." (the pattern that found sentences is gone), a pause
  check that warned about a voice's own pause, "two thousand nine" from a British voice, a listing that
  showed "p.m" without its full stop, two misleading labels, subtitle lines that split "4 | p.m.", a name or
  a clause, a list without bullets whose lines ran together, and a link on a house number that switched off
  the reading of the street and the state beside it. The changes after the sixth report were checked by
  tests and renders, not by a seventh agent.
- Subtitle lines: on the 600 scripts above at 42 characters, lines that end on a word that leads on ("the",
  "at", "since") fell from 539 to 1, on an auxiliary or a determiner ("has", "is", "every") from 313 to 1,
  breaks inside a name from 85 to none and after a bare number from 42 to none; breaks at a comma, colon or
  dash rose from 2,014 to 2,589, and breaks before a word that starts a clause or a phrase ("and",
  "because", "at") from 1,716 to 2,485, for 2.2% more lines. Those counts use the rule's own word lists. Of
  30 changed sentences drawn at random after each of the last two changes, 25 read better both times, 4 and
  3 the same, 1 and 2 worse; the rule cannot know that "fire notice" is one thing, and the last two fresh
  agents each still moved five or six breaks by hand.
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
- A word with two readings is chosen wrong about once in twenty, and `check.ts` cannot tell: the recogniser
  writes "lives" for both. `say.ts` lists each choice so that it can be checked against the meaning. "You
  read its summary." alone is the past as readily as the present, and is read as the past.
- A word in capitals that no dictionary has is spelled or said by a rule of thumb, and the rule is wrong for
  some ("UNECE" comes out as a word). `say.ts` lists each such word. `check.ts` is no help with these: the
  recogniser writes "Json" whether "JSON" or the name Jason was said.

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
- **[CMUdict](https://github.com/cmusphinx/cmudict)**, the CMU Pronouncing Dictionary (Carnegie Mellon
  University, BSD 2-Clause): names and other words that misaki's dictionaries lack.
- The chooser for words with two readings was trained on
  **[Wikipedia Homograph Data](https://github.com/google-research-datasets/WikipediaHomographData)**
  (Gorman, Mazovetskiy and Nikolaev, 2018; Apache-2.0) and on sentences written for it. Its list of what
  class a common word usually is was counted from public-domain books of
  [Project Gutenberg](https://www.gutenberg.org) and sentences of [Tatoeba](https://tatoeba.org)
  (CC BY 2.0 FR), tagged with spaCy.
- **[Moonshine](https://github.com/moonshine-ai/moonshine)** base by Useful Sensors (MIT), as ONNX files
  from onnx-community: the recogniser behind `check.ts`. **[ONNX Runtime](https://onnxruntime.ai)** by
  Microsoft (MIT) runs both models.
- The pitch tracker implements Paul Boersma's autocorrelation method (1993) and was checked against
  [Praat](https://www.praat.org) (Boersma and Weenink), run through Parselmouth. Loudness follows
  ITU-R BS.1770.
- The original seven examples were screened with UTMOS (Saeki et al., 2022) and SCOREQ (Ragano et al., 2024).

The models, dictionaries and npm packages are downloaded by `setup.ts`; none of them is stored here.
