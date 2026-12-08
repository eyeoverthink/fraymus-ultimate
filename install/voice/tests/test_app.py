"""Unit tests for the voice service, with fake engines (no model files needed)."""
import io
import os
import sys
import unittest
import wave

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import app  # noqa: E402


class FakeKokoro:
    def __init__(self, fail=False):
        self.fail = fail
        self.calls = []

    def create(self, text, voice, speed, lang):
        if self.fail:
            raise RuntimeError("onnx broke")
        self.calls.append((text, voice))
        return [0.0, 0.5, -0.5, 0.25] * 6000, 24000


class FakePiper:
    def synthesize_wav(self, text, w):
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(22050)
        w.writeframes(b"\x00\x00" * 22050)


class Tts(unittest.TestCase):
    def test_kokoro_first(self):
        k = FakeKokoro()
        wav, engine, voice = app.synthesize("Hello there.", kokoro=lambda: k)
        self.assertEqual(engine, "kokoro")
        self.assertEqual(voice, app.KOKORO_VOICE)
        self.assertAlmostEqual(app.wav_seconds(wav), 1.0, places=1)
        with wave.open(io.BytesIO(wav)) as w:
            self.assertEqual((w.getnchannels(), w.getframerate()), (1, 24000))

    def test_piper_fallback_when_kokoro_fails(self):
        orig = app.piper_path
        app.piper_path = lambda voice=None: "/models/studio/piper/en_US-lessac-high.onnx"
        try:
            wav, engine, voice = app.synthesize("Hi", kokoro=lambda: FakeKokoro(fail=True), piper=lambda p: FakePiper())
        finally:
            app.piper_path = orig
        self.assertEqual((engine, voice), ("piper", "en_US-lessac-high"))
        self.assertAlmostEqual(app.wav_seconds(wav), 1.0, places=1)

    def test_both_fail_reports_both(self):
        orig = app.piper_path
        app.piper_path = lambda voice=None: None
        try:
            with self.assertRaises(RuntimeError) as cm:
                app.synthesize("Hi", kokoro=lambda: FakeKokoro(fail=True))
        finally:
            app.piper_path = orig
        self.assertIn("kokoro", str(cm.exception))
        self.assertIn("piper", str(cm.exception))

    def test_markdown_is_not_read_aloud(self):
        k = FakeKokoro()
        app.synthesize("**Bold** [link](http://x) ![img](/a.png) ```code``` done", kokoro=lambda: k)
        said = k.calls[0][0]
        self.assertNotIn("http", said)
        self.assertNotIn("*", said)
        self.assertIn("link", said)
        self.assertIn("code omitted", said)

    def test_empty_text_is_an_error(self):
        with self.assertRaises(ValueError):
            app.synthesize("  ![x](/y.png) ", kokoro=lambda: FakeKokoro())


class FakeSeg:
    def __init__(self, t):
        self.text = t


class FakeInfo:
    language = "en"
    duration = 2.5


class FakeWhisper:
    def transcribe(self, path, **kw):
        self.kw = kw
        assert os.path.getsize(path) > 0
        return iter([FakeSeg(" Hello"), FakeSeg(" world. ")]), FakeInfo()


class Stt(unittest.TestCase):
    def test_transcribe_joins_segments(self):
        m = FakeWhisper()
        r = app.transcribe(b"RIFF....", model=m)
        self.assertEqual(r, {"text": "Hello world.", "language": "en", "seconds": 2.5})
        self.assertEqual(m.kw["language"], "en")

    def test_empty_audio_is_an_error(self):
        with self.assertRaises(ValueError):
            app.transcribe(b"", model=FakeWhisper())


if __name__ == "__main__":
    unittest.main()
