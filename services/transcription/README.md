---
title: Transcription Service
emoji: "\U0001F399"
colorFrom: blue
colorTo: purple
sdk: docker
app_port: 8000
---

# Transcription Service

FastAPI-based audio transcription and speaker diarization service using faster-whisper.

## Endpoints

- `POST /transcribe` - Transcribe an audio file (returns text + segments)
- `POST /diarize` - Transcribe with speaker diarization (returns speaker-labeled segments)
- `GET /health` - Health check

## Environment Variables

- `WHISPER_MODEL_SIZE` - Whisper model size (default: `base`)
- `WHISPER_DEVICE` - Device to use (default: `cpu`)
- `WHISPER_COMPUTE_TYPE` - Compute type (default: `int8`)
