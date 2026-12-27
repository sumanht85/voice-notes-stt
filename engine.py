"""Model ownership and bounded in-memory audio decoding."""
import io
import os
from pathlib import Path

import av
import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.vad import VadOptions, get_speech_timestamps

RATE = 16000
MAX_SECONDS = 300
VAD = VadOptions(threshold=0.4, min_speech_duration_ms=96,
                 min_silence_duration_ms=150, speech_pad_ms=0)


def voice_end(samples):
    spans = get_speech_timestamps(samples, vad_options=VAD)
    return spans[-1]["end"] if spans else 0


class BadAudio(Exception):
    pass


def decode(data, fmt):
    """Force the expected demuxer and prevent external network reads."""
    blocks = []
    total = 0
    try:
        with av.open(io.BytesIO(data), format=fmt, options={"protocol_whitelist": "pipe"}) as src:
            if not src.streams.audio:
                raise BadAudio
            converter = av.AudioResampler(format="flt", layout="mono", rate=RATE)
            def append(frame):
                nonlocal total
                for block in converter.resample(frame):
                    total += block.samples
                    if total > MAX_SECONDS * RATE:
                        raise BadAudio
                    blocks.append(block.to_ndarray().reshape(-1))
            for frame in src.decode(audio=0):
                append(frame)
            append(None)
    except (av.error.FFmpegError, ValueError, EOFError, IndexError) as exc:
        raise BadAudio from exc
    if not total:
        raise BadAudio
    return np.concatenate(blocks)


class Engine:
    def __init__(self):
        device = os.getenv("STT_DEVICE", "cpu")
        if device not in ("cpu", "cuda"):
            raise ValueError("STT_DEVICE must be cpu or cuda")
        precision = os.getenv("STT_COMPUTE", "int8" if device == "cpu" else "float16")
        root = Path(os.getenv("STT_MODELS", "models"))
        self.models = {}
        for size in ("tiny", "small"):
            self.models[size] = WhisperModel(
                str(root / size), device=device, compute_type=precision,
                cpu_threads=int(os.getenv("STT_THREADS", "4")), local_files_only=True)
        # Initialize Silero and warm the live encoder before becoming ready.
        silence = np.zeros(RATE, dtype=np.float32)
        voice_end(silence)
        self.transcribe(silence, "en", True)

    def transcribe(self, samples, language, live):
        size = "tiny" if live else "small"
        segments, info = self.models[size].transcribe(
            samples, language=language, beam_size=1 if live else 3,
            temperature=0, without_timestamps=True, vad_filter=not live,
            condition_on_previous_text=not live)
        return {"text": "".join(s.text for s in segments).strip(),
                "model": f"Systran/faster-whisper-{size}", "language": info.language}

    def upload(self, data, fmt, language):
        return self.transcribe(decode(data, fmt), language, False)
