# Phonemes for `[word](/phonemes/)`

To fix a pronunciation, first look at what the engine does, then change only what is wrong:

```bash
node scripts/say.ts --text "Meet the Novalume Sundial, the lead sponsor." --phonemes
# Novalume   /nˈOvᵊljˌum/   guessed: not in the dictionary
# lead       /lˈid/   chosen: guide, in front, a leash or cable; for the other reading (the metal) write [lead](/lˈɛd/)
node scripts/say.ts --text "Meet the [Novalume](/nˈOvəlˌum/) Sundial, the lead sponsor." --out out/meet.wav
```

`--phonemes` works with `--script` too, and that is how to check a script: a reading can depend on the lines
around the word. For a word with two readings, the line holds the link for the other one: copy it as printed.
For anything else, other words are often enough and easier to get right than phonemes: `[Novalume](=nova loom)`
says "nova loom" and keeps "Novalume" in the captions and word times, as a phoneme link does, and
`[UNECE](=U N E C E)` spells a word that would be said as one. In phonemes, put
`ˈ` before the vowel of the stressed syllable and `ˌ` before a secondary stress; a word with no stress mark
sounds swallowed. A link may cover several words: `[New York](/nˈu jˈɔɹk/)`.

`check.ts` compares a linked word by the sounds it was given, and prints what the recogniser wrote for it
("Nguyen" as "Wynn"): that spelling is the evidence of how it came out.

## Vowels

| Symbol | As in | Symbol | As in |
|---|---|---|---|
| `i` | s**ee** | `u` | t**oo** |
| `ɪ` | s**i**t | `ʊ` | b**oo**k |
| `ɛ` | b**e**d | `ʌ` | c**u**t |
| `æ` | c**a**t (American) | `a` | c**a**t (British) |
| `ɑ` | f**a**ther, American h**o**t | `ɒ` | h**o**t (British) |
| `ɔ` | c**au**ght | `ɜ` | b**ir**d (`ɜɹ` American, `ɜː` British) |
| `ə` | **a**bout, lett**er** (`əɹ` American) | `ᵊ` | the faint vowel in pix**e**l, butt**o**n |
| `ᵻ` | box**e**s (American) | `ɐ` | the article **a**, **a**ccept |
| `ː` | lengthens the vowel before it (British: `siː`) | | |
| `A` | s**ay** | `I` | h**igh** |
| `W` | h**ow** | `Y` | s**oy** |
| `O` | g**o** (American) | `Q` | g**o** (British) |

Before r, American then British: n**ear** `ɪɹ` `ɪə`, h**air** `ɛɹ` `ɛː`, c**ar** `ɑɹ` `ɑː`, f**our** `ɔɹ` `ɔː`,
t**our** `ʊɹ` `ʊə`, f**ire** `Iəɹ`, h**our** `Wəɹ`.

## Consonants

`b d f h k l m n p s t v w z` sound as written. The rest:

| Symbol | As in | Symbol | As in |
|---|---|---|---|
| `ɡ` | **g**o | `ŋ` | si**ng** |
| `ɹ` | **r**ed | `j` | **y**es |
| `ʃ` | **sh**ip | `ʒ` | vi**s**ion |
| `θ` | **th**in | `ð` | **th**is |
| `ʧ` | **ch**ur**ch** | `ʤ` | **j**ump |
| `T` | the soft t in bu**tt**er (American) | | |

American voices start with `a`, British with `b`; each reads its own column of symbols, so copy symbols
from `--phonemes` output made with the same `--voice` or `--persona` as the clip.
