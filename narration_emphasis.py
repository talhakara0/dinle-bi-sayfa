import re
import unicodedata
from difflib import SequenceMatcher
from functools import lru_cache
from pathlib import Path

import numpy as np


LETTER = r"[^\W\d_]"
CAPITAL = r"[A-ZÇĞİÖŞÜÂÎÛ]"
WORD = re.compile(rf"(?<!\w){LETTER}+(?:['’]{LETTER}+)?(?!\w)")
SPACED = re.compile(rf"(?<![\w'’]){LETTER}(?: +{LETTER}){{2,}}(?![\w'’])")
INFLECTION = re.compile(r"(?:ları|leri|lar|ler|dır|dir|dur|dür|tır|tir|tur|tür)$")
SENTENCE = re.compile(r"[^.!?…\n]+[.!?…]*")
ROMAN = re.compile(r"M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})")
VOWELS = frozenset("AEIİOÖUÜÂÎÛ")
LETTER_NAMES = dict(zip(
    "ABCÇDEFGĞHIİJKLMNOÖPRSŞTUÜVYZ",
    "a be ce çe de e fe ge yumuşak-ge he ı i je ke le me ne o ö pe re se şe te u ü ve ye ze".split(),
))
ABBREVIATION_READINGS = {"MGM": "me ge me", "OED": "o e de", "TBMM": "te be me me"}
COMMON_ABBREVIATIONS = frozenset(ABBREVIATION_READINGS).union("""
AB ABD ALES ASELSAN COVID İTÜ KDV KPSS MEB NASA NATO ODTÜ ÖSYM SGK TCDD TDK
TCMB TRT TUSAŞ TÜBİTAK TÜİK UNESCO UNICEF YÖK TC AŞ ÖC
""".split())
DOTTED_KNOWN = '|'.join(r'\. *'.join(code) for code in sorted(COMMON_ABBREVIATIONS, key=lambda code: (-len(code), code)))
DOTTED = re.compile(
    rf"(?<![\w.])(?:{DOTTED_KNOWN}|{CAPITAL}(?:\.{CAPITAL})+)\.?(?P<suffix>['’]{LETTER}+)?"
    rf"(?!\w|\.(?:\d|{CAPITAL}\.))"
)
TURKISH_LOWER = str.maketrans({"İ": "i", "I": "ı"})
EMPHASIS_GAIN = 10 ** (1.5 / 20)
FALLBACK_WORDS = frozenset("""
acil asla bak bekle bırak bunu çabuk derhal dikkat dinle dur evet gel geri git
hayır hemen kesin lütfen mutlaka sakın şimdi sus tamam unutma yap yapma yalnız yeter
akdeniz ege marmara karadeniz türkiye iran ırak gürcistan bulgaristan yunanistan
suriye romanya libya mısır azerbaycan ermenistan kazakistan moğolistan rusya
fransa pakistan hindistan türkmenistan özbekistan almanya kırgızistan
""".split())


def turkish_lower(text):
    return text.translate(TURKISH_LOWER).lower()


@lru_cache(maxsize=1024)
def is_abbreviation(frontend, word):
    return word in COMMON_ABBREVIATIONS or turkish_lower(frontend.spoken(word)) != turkish_lower(word)


@lru_cache(maxsize=1)
def local_words():
    try:
        with Path('/usr/share/hunspell/tr_TR.dic').open(encoding='utf-8') as dictionary:
            words = (line.split('/', 1)[0].strip().split(maxsplit=1) for line in dictionary)
            return FALLBACK_WORDS.union(
                turkish_lower(entry[0]) for entry in words
                if entry and entry[0].isalpha() and (entry[0].islower() or entry[0].istitle())
            )
    except (OSError, UnicodeError):
        return FALLBACK_WORDS


def attested(word, nearby_words):
    known = local_words()
    if word in nearby_words or word in known:
        return True
    suffix = INFLECTION.search(word)
    if suffix and suffix.start() >= 4:
        stem = word[:suffix.start()]
        return stem in nearby_words or stem in known
    return False


def is_emphasis_word(word, frontend, nearby_words):
    return (
        len(word) >= 3 and word.isalpha() and word.isupper() and not ROMAN.fullmatch(word)
        and any(letter in VOWELS for letter in word)
        and attested(turkish_lower(word), nearby_words)
        and not is_abbreviation(frontend, word)
    )


def split_spaced_run(letters, frontend, nearby_words):
    if not letters.isupper() or len(letters) > 85 or letters in COMMON_ABBREVIATIONS:
        return None
    if is_emphasis_word(letters, frontend, nearby_words):
        return [letters]

    # Find a complete reading for the run. Prefer the fewest whole words;
    # leave short linking words and unrecognized or ambiguous runs intact.
    paths = {len(letters): [(0, ())]}
    for start in range(len(letters) - 3, -1, -1):
        choices = []
        for end in range(start + 2, min(len(letters), start + 24) + 1):
            if end not in paths:
                continue
            word = letters[start:end]
            link = start > 0 and end < len(letters) and word in {"VE", "İLE"}
            if not link and not is_emphasis_word(word, frontend, nearby_words):
                continue
            choices.extend((count + 1, (word, *rest)) for count, rest in paths[end])
        if choices:
            paths[start] = sorted(set(choices))[:2]
    options = paths.get(0, [])
    if not options or (len(options) > 1 and options[0][0] == options[1][0]):
        return None
    return options[0][1]


def spoken_abbreviations(text, complete=True):
    def dotted_name(match):
        suffix = match.group('suffix') or ''
        spelling = match.group().removesuffix(suffix)
        abbreviation = spelling.replace('.', '').replace(' ', '')
        if ' ' in spelling and abbreviation not in COMMON_ABBREVIATIONS:
            return match.group()
        if any(letter not in LETTER_NAMES for letter in abbreviation):
            return match.group()
        names = ' '.join(LETTER_NAMES[letter] for letter in abbreviation).replace('yumuşak-ge', 'yumuşak ge')
        last_period = complete and spelling.endswith('.') and not text[match.end():].strip()
        return names + turkish_lower(suffix[1:]) + ('.' if last_period else '')

    def known_name(match):
        abbreviation, _, suffix = match.group().replace('’', "'").partition("'")
        if abbreviation not in ABBREVIATION_READINGS:
            return match.group()
        return ABBREVIATION_READINGS[abbreviation] + turkish_lower(suffix)

    text = DOTTED.sub(dotted_name, text)
    return WORD.sub(known_name, text)


def prepare_narration(text, frontend):
    nearby_words = {match.group() for match in WORD.finditer(text) if match.group().islower()}

    # Letter spacing is ambiguous. Join it only when the resulting word has
    # support from Turkish vocabulary or occurs elsewhere in ordinary spelling.
    def join_spaced(match):
        spaced = match.group()
        joined = spaced.replace(" ", "")
        words = split_spaced_run(joined, frontend, nearby_words)
        return ' '.join(words) if words else spaced

    text = SPACED.sub(join_spaced, text)
    prose_words = set()
    for sentence in SENTENCE.finditer(text):
        words = list(WORD.finditer(text, sentence.start(), sentence.end()))
        lowercase = sum(match.group().islower() for match in words)
        if lowercase >= 2 or (lowercase == 1 and sentence.group().endswith((".", "!", "?", "…"))):
            prose_words.update(match.start() for match in words)

    output = []
    emphasized = set()
    left = 0
    for index, match in enumerate(WORD.finditer(text)):
        if not is_emphasis_word(match.group(), frontend, nearby_words):
            continue
        output.extend((text[left:match.start()], turkish_lower(match.group())))
        left = match.end()
        if match.start() in prose_words:
            emphasized.add(index)
    output.append(text[left:])
    text = "".join(output)
    if not emphasized:
        return spoken_abbreviations(text), emphasized

    # Remap accent targets after any letter-by-letter expansions earlier in the line.
    words = list(WORD.finditer(text))
    positions = {words[index].start() for index in emphasized}
    chunks = []
    absolute = left = 0
    new_positions = set()
    for start in sorted(positions):
        prefix = spoken_abbreviations(text[left:start], complete=False)
        chunks.append(prefix)
        absolute += len(prefix)
        new_positions.add(absolute)
        left = start
    chunks.append(spoken_abbreviations(text[left:]))
    expanded = "".join(chunks)
    return expanded, {index for index, match in enumerate(WORD.finditer(expanded)) if match.start() in new_positions}


def word_key(text):
    return "".join(
        char for char in unicodedata.normalize("NFKD", turkish_lower(text))
        if char.isalpha()
    )


def emphasis_intervals(spoken_words, text, emphasized, sample_rate):
    if not emphasized:
        return
    written = [word_key(match.group()) for match in WORD.finditer(text)]
    spoken = [word_key(word.text) for word in spoken_words]
    alignment = SequenceMatcher(None, written, spoken, autojunk=False)
    for written_start, spoken_start, size in alignment.get_matching_blocks():
        for offset in range(size):
            if written_start + offset in emphasized:
                word = spoken_words[spoken_start + offset]
                yield round(word.start * sample_rate), round(word.end * sample_rate)


def amplify_segment(segment, sample_rate):
    ramp = min(round(sample_rate * 0.02), len(segment) // 3)
    if not ramp:
        return
    peak = float(np.max(np.abs(segment)))
    if not peak:
        return
    gain = max(1.0, min(EMPHASIS_GAIN, 0.99 / peak))
    fade = np.linspace(1.0, gain, ramp, dtype=segment.dtype)
    segment[:ramp] *= fade
    segment[ramp:-ramp] *= gain
    segment[-ramp:] *= fade[::-1]


def emphasize_audio(audio, sample_rate, spoken_words, text, emphasized):
    if not emphasized:
        return audio
    audio = audio.copy()
    for start, end in emphasis_intervals(spoken_words, text, emphasized, sample_rate):
        amplify_segment(audio[max(0, start):end], sample_rate)
    return audio
