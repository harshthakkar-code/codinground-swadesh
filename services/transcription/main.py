from __future__ import annotations

import io
import logging
import os
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
from diarize import diarize as run_diarization
from fastapi import FastAPI, File, UploadFile
from fastapi.responses import JSONResponse
from faster_whisper import WhisperModel

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="Transcription & Diarization Service")

WHISPER_MODEL_SIZE = os.environ.get("WHISPER_MODEL_SIZE", "base")
WHISPER_DEVICE = os.environ.get("WHISPER_DEVICE", "cpu")
WHISPER_COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE_TYPE", "int8")

whisper_model: WhisperModel | None = None


@app.on_event("startup")
async def load_models() -> None:
    global whisper_model

    logger.info("Loading Faster-Whisper model (%s)…", WHISPER_MODEL_SIZE)
    whisper_model = WhisperModel(
        WHISPER_MODEL_SIZE,
        device=WHISPER_DEVICE,
        compute_type=WHISPER_COMPUTE_TYPE,
    )
    logger.info("Faster-Whisper ready.")
    logger.info("Diarization uses local `diarize` library — no API keys needed.")


@app.get("/health")
async def health() -> dict:
    return {
        "status": "ok",
        "whisper": whisper_model is not None,
    }


def _read_audio(raw_bytes: bytes) -> tuple[np.ndarray, int]:
    """Read audio bytes into a numpy array, converting to 16 kHz mono."""
    audio, sr = sf.read(io.BytesIO(raw_bytes))
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    if sr != 16000:
        ratio = sr / 16000
        length = round(len(audio) / ratio)
        indices = np.arange(length) * ratio
        low = np.floor(indices).astype(int)
        high = np.minimum(low + 1, len(audio) - 1)
        frac = indices - low
        audio = audio[low] * (1 - frac) + audio[high] * frac
        sr = 16000
    return audio.astype(np.float32), sr


@app.post("/transcribe")
async def transcribe(file: UploadFile = File(...)) -> JSONResponse:
    """Transcribe a single WAV chunk and return text segments."""
    if whisper_model is None:
        return JSONResponse({"error": "Model not loaded"}, status_code=503)

    raw = await file.read()
    audio, sr = _read_audio(raw)

    segments_out: list[dict] = []
    segments, info = whisper_model.transcribe(
        audio,
        beam_size=3,
        language=None,
        vad_filter=True,
    )
    for seg in segments:
        segments_out.append(
            {
                "start": round(seg.start, 3),
                "end": round(seg.end, 3),
                "text": seg.text.strip(),
            }
        )

    full_text = " ".join(s["text"] for s in segments_out)
    return JSONResponse(
        {
            "text": full_text,
            "segments": segments_out,
            "language": info.language,
            "language_probability": round(info.language_probability, 3),
        }
    )


@app.post("/diarize")
async def diarize_endpoint(file: UploadFile = File(...)) -> JSONResponse:
    """Run speaker diarization + transcription on a full recording."""
    if whisper_model is None:
        return JSONResponse({"error": "Whisper model not loaded"}, status_code=503)

    raw = await file.read()

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp.write(raw)
        tmp_path = Path(tmp.name)

    try:
        audio, sr = _read_audio(raw)

        logger.info("Running local diarization on %d samples…", len(audio))
        diarization_result = run_diarization(str(tmp_path))

        logger.info(
            "Diarization found %d speakers, running whisper transcription…",
            diarization_result.num_speakers,
        )
        whisper_segments_iter, _ = whisper_model.transcribe(
            audio, beam_size=5, language=None, vad_filter=True
        )
        whisper_segments = [
            {"start": s.start, "end": s.end, "text": s.text.strip()}
            for s in whisper_segments_iter
        ]

        speaker_segments: list[dict] = []
        for seg in diarization_result.segments:
            turn_start = seg.start
            turn_end = seg.end
            speaker = seg.speaker

            turn_text_parts: list[str] = []
            for ws in whisper_segments:
                overlap_start = max(turn_start, ws["start"])
                overlap_end = min(turn_end, ws["end"])
                if overlap_end > overlap_start:
                    ws_duration = ws["end"] - ws["start"]
                    if ws_duration > 0:
                        overlap_ratio = (overlap_end - overlap_start) / ws_duration
                        if overlap_ratio > 0.3:
                            turn_text_parts.append(ws["text"])

            text = " ".join(turn_text_parts).strip()
            if text:
                speaker_segments.append(
                    {
                        "speaker": speaker,
                        "start": round(turn_start, 3),
                        "end": round(turn_end, 3),
                        "text": text,
                    }
                )

        speakers = sorted(set(s["speaker"] for s in speaker_segments))
        return JSONResponse(
            {
                "segments": speaker_segments,
                "speakers": speakers,
                "speaker_count": len(speakers),
            }
        )
    finally:
        tmp_path.unlink(missing_ok=True)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)
