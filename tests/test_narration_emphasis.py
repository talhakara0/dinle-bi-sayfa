from types import SimpleNamespace
import unittest

import numpy as np

from narration_emphasis import emphasize_audio, prepare_narration


class Frontend:
    def spoken(self, text):
        return {"PTT": "pe te te"}.get(text, text)


class NarrationEmphasisTest(unittest.TestCase):
    frontend = Frontend()

    def test_joins_and_emphasizes_spaced_word_but_preserves_abbreviations(self):
        self.assertEqual(
            prepare_narration("Kapıyı S A K I N açma. TBMM ve PTT burada.", self.frontend),
            ("Kapıyı sakın açma. te be me me ve PTT burada.", {1}),
        )
        self.assertEqual(
            prepare_narration("BUNU ŞİMDİ YAP", self.frontend),
            ("bunu şimdi yap", set()),
        )

    def test_emphasis_only_changes_the_selected_word_with_room_for_peaks(self):
        audio = np.full(1000, 0.3, dtype=np.float32)
        audio[700:750] = 0.98
        words = [
            SimpleNamespace(text="te", start=0.0, end=0.1),
            SimpleNamespace(text="be", start=0.1, end=0.2),
            SimpleNamespace(text="sakın", start=0.2, end=0.5),
            SimpleNamespace(text="gitme", start=0.5, end=1.0),
        ]
        emphasized = emphasize_audio(audio, 1000, words, "TBMM sakın gitme", {1})
        np.testing.assert_array_equal(audio[:200], emphasized[:200])
        np.testing.assert_array_equal(audio[500:], emphasized[500:])
        self.assertEqual(emphasized[200], audio[200])
        self.assertEqual(emphasized[499], audio[499])
        self.assertAlmostEqual(emphasized[350] / audio[350], 10 ** (1.5 / 20), places=6)
        self.assertLessEqual(float(np.max(np.abs(emphasized))), 0.99)

    def test_rare_codes_and_roman_numerals_keep_their_original_spelling(self):
        text = "Bugün QAZT kodu ile A Q T Z ve XII kayıtlarını açtık."
        self.assertEqual(prepare_narration(text, self.frontend), (text, set()))

    def test_only_the_words_in_mixed_prose_get_emphasis(self):
        text = "ACİL DUYURU. SAKIN çıkma, dedi. Ardından D U R dedi."
        self.assertEqual(
            prepare_narration(text, self.frontend),
            ("acil duyuru. sakın çıkma, dedi. Ardından dur dedi.", {2, 6}),
        )

    def test_locally_attested_words_work_beyond_the_dictionary(self):
        text = "Zurnacı geldi. Z U R N A C I burada kaldı, dedi."
        spoken, emphasis = prepare_narration(text.replace("Zurnacı", "zurnacı"), self.frontend)
        self.assertIn("zurnacı burada", spoken)
        self.assertEqual(emphasis, {2})

    def test_letter_spaced_names_and_multiple_words(self):
        self.assertEqual(prepare_narration("T Ü R K İ Y E", self.frontend), ("türkiye", set()))
        self.assertEqual(prepare_narration("R U H V E B E D E N", self.frontend), ("ruh VE beden", set()))

    def test_dotted_abbreviations_and_suffixes(self):
        self.assertEqual(
            prepare_narration("T.C. ve T. B. M. M. burada. TBMM’ne iletildi. MGM ve OED.", self.frontend),
            ("te ce ve te be me me burada. te be me mene iletildi. me ge me ve o e de.", set()),
        )
        self.assertEqual(prepare_narration("T.O.5.14.c", self.frontend), ("T.O.5.14.c", set()))
        self.assertEqual(prepare_narration("T.C. T.B.M.M.", self.frontend), ("te ce te be me me.", set()))

    def test_expanding_a_dotted_abbreviation_keeps_later_emphasis_on_the_correct_word(self):
        self.assertEqual(
            prepare_narration("T.B.M.M. bunu SAKIN unutmasın.", self.frontend),
            ("te be me me bunu sakın unutmasın.", {5}),
        )


if __name__ == "__main__":
    unittest.main()
