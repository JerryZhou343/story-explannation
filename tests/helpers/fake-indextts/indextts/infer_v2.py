import math
import struct
import wave


class IndexTTS2:
    def __init__(self, cfg_path=None, model_dir=None):
        self.cfg_path = cfg_path
        self.model_dir = model_dir

    def infer(self, spk_audio_prompt, text, output_path, verbose=False):
        if "__FAIL_INDEXTTS__" in text:
            raise RuntimeError("fake IndexTTS failure")
        sample_rate = 16000
        duration_seconds = 2
        with wave.open(output_path, "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(sample_rate)
            frames = b"".join(
                struct.pack("<h", int(3000 * math.sin(2 * math.pi * 440 * index / sample_rate)))
                for index in range(sample_rate * duration_seconds)
            )
            handle.writeframes(frames)


IndexTTS = IndexTTS2
