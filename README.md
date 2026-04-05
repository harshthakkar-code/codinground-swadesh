# Reliable Recording & Transcription Pipeline

A full-stack application for recording or uploading audio and producing speaker-labeled transcriptions with zero data loss. Handles long recordings (1-2 hours) by splitting audio into chunks for reliable delivery and real-time preview.

## Features

- **Live Recording** — Record audio directly in the browser with real-time waveform visualization
- **Audio Upload** — Upload existing audio files (WAV, MP3, FLAC, OGG, M4A, WebM) for transcription
- **Speaker Diarization** — Automatically identifies speakers and labels segments as `Speaker 1`, `Speaker 2`, etc.
- **Real-time Transcription** — Live preview of transcribed text while recording, with final speaker-labeled output after processing
- **Zero Data Loss** — Client-side OPFS buffering, server-side chunk acknowledgment, and automatic reconciliation
- **Recordings Library** — Browse all past recordings, view transcripts, and export as text

## Architecture

```
Browser (Next.js)                    Server (Hono/Bun)                Python Sidecar (FastAPI)
┌──────────────────┐                ┌──────────────────┐             ┌──────────────────┐
│  Record audio    │  chunks/upload │  Save to disk    │  /transcribe│  Faster-Whisper  │
│  Store in OPFS   │───────────────>│  Ack in Postgres │────────────>│  (real-time)     │
│  Upload chunks   │                │                  │             │                  │
│  Show live text  │<── SSE ────────│  Notify clients  │  /diarize   │  diarize lib     │
│  Upload files    │                │  Concatenate WAV │────────────>│  (speaker ID)    │
└──────────────────┘                └──────────────────┘             └──────────────────┘
                                           │
                                    ┌──────┴──────┐
                                    │  PostgreSQL  │
                                    │  (Drizzle)   │
                                    └─────────────┘
```

### Recording Flow

1. Browser records audio and splits it into 5-second WAV chunks
2. Each chunk is persisted in OPFS (survives tab crashes / network drops)
3. Chunks upload to the server with retry + exponential backoff
4. Server saves chunk to disk, acks in the database, and sends it to the Python sidecar for real-time transcription
5. Live transcription text streams back via SSE
6. On stop: server concatenates all chunks, runs full diarization, and stores speaker-labeled segments

### Upload Flow

1. User picks an audio file from disk
2. File uploads to `POST /api/recordings/upload`
3. Server saves the file, creates a DB entry, and responds immediately with the recording ID
4. In the background: the file is sent to the Python sidecar for diarization + transcription
5. User is redirected to the detail page which auto-polls until results are ready

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Next.js (App Router), React, TailwindCSS, shadcn/ui |
| Backend API | Hono on Bun |
| Database | PostgreSQL with Drizzle ORM |
| Transcription | Faster-Whisper (local, free) |
| Speaker Diarization | `diarize` library (local, no API keys) |
| Python Sidecar | FastAPI + Uvicorn |
| Monorepo | Turborepo, npm workspaces |

## Prerequisites

- **Node.js** >= 18 and **npm** >= 10
- **Bun** runtime (for the server)
- **Python** >= 3.10 (for the transcription sidecar)
- **PostgreSQL** database
- **ffmpeg** (required by Faster-Whisper)

## Getting Started

### 1. Install Node dependencies

```bash
npm install
```

### 2. Set up PostgreSQL

Make sure you have a PostgreSQL instance running. Update the connection string in `apps/server/.env`:

```env
DATABASE_URL=postgresql://postgres:password@localhost:5432/my-better-t-app
CORS_ORIGIN=http://localhost:3001
NODE_ENV=development
TRANSCRIPTION_SERVICE_URL=http://localhost:8000
```

Push the schema to the database:

```bash
npm run db:push
```

### 3. Set up the Python transcription sidecar

```bash
cd services/transcription
python3 -m venv venv
source venv/bin/activate    # On Windows: venv\Scripts\activate
pip install -r requirements.txt
```

Start the sidecar:

```bash
python3 main.py
```

This starts the FastAPI service on `http://localhost:8000`. On first run it downloads the Whisper model (~150 MB for the `base` model).

You can configure the model via environment variables:

```bash
WHISPER_MODEL_SIZE=base      # tiny, base, small, medium, large-v3
WHISPER_DEVICE=cpu           # cpu or cuda
WHISPER_COMPUTE_TYPE=int8    # int8, float16, float32
```

### 4. Start the development servers

In a separate terminal (from the project root):

```bash
npm run dev
```

This starts both apps via Turborepo:

- **Web app:** [http://localhost:3001](http://localhost:3001)
- **API server:** [http://localhost:3000](http://localhost:3000)

### Quick start summary

```bash
# Terminal 1 — Python sidecar
cd services/transcription
source venv/bin/activate
python3 main.py

# Terminal 2 — Node apps
npm run dev
```

Then open [http://localhost:3001](http://localhost:3001).

## Pages

| Route | Description |
|-------|-------------|
| `/` | Home — list of all recordings with status, duration, speaker count. Upload audio button. |
| `/recorder` | Record audio or upload a file. Live waveform, real-time transcript, controls. |
| `/recordings/[id]` | Detail view — full speaker-labeled transcript with timestamps, export button. Auto-polls while processing. |

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/recordings` | List all recordings |
| `POST` | `/api/recordings` | Create a new recording (live recording flow) |
| `POST` | `/api/recordings/upload` | Upload an audio file for transcription + diarization |
| `POST` | `/api/recordings/:id/chunks` | Upload a single audio chunk |
| `PATCH` | `/api/recordings/:id/complete` | Mark recording as complete, trigger diarization |
| `GET` | `/api/recordings/:id/status` | Get recording status and acked chunk indices |
| `POST` | `/api/recordings/:id/reconcile` | Re-upload a missing chunk |
| `GET` | `/api/recordings/:id/transcript` | Get full transcript (preview or final) |
| `GET` | `/api/recordings/:id/transcript/stream` | SSE stream for real-time transcription updates |

## Database Schema

Three tables managed by Drizzle ORM:

- **recordings** — id, status (`recording` / `uploading` / `transcribing` / `completed` / `failed`), timestamps, duration, speaker count
- **chunks** — id, recording reference, chunk index, file path, size, duration, ack timestamp
- **transcriptions** — id, recording reference, speaker label, start/end time, text, `isFinal` flag

## Project Structure

```
Swades-AI-Hackathon/
├── apps/
│   ├── web/                    # Next.js frontend
│   │   └── src/
│   │       ├── app/            # Pages (home, recorder, recording detail)
│   │       ├── hooks/          # useRecorder, useRecordingPipeline
│   │       ├── lib/            # OPFS storage, upload queue
│   │       └── components/     # UI components (header, waveform)
│   └── server/                 # Hono API server
│       └── src/
│           ├── index.ts        # Server entry point
│           └── routes/         # API route handlers
├── packages/
│   ├── ui/                     # Shared shadcn/ui components
│   ├── db/                     # Drizzle ORM schema & config
│   ├── env/                    # Type-safe env validation (Zod)
│   └── config/                 # Shared TypeScript config
└── services/
    └── transcription/          # Python FastAPI sidecar
        ├── main.py             # Transcription + diarization endpoints
        ├── requirements.txt    # Python dependencies
        └── Dockerfile          # Container build
```

## Available Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start all apps in development mode |
| `npm run build` | Build all apps |
| `npm run dev:web` | Start only the web app |
| `npm run dev:server` | Start only the server |
| `npm run check-types` | TypeScript type checking |
| `npm run db:push` | Push schema changes to database |
| `npm run db:generate` | Generate database client/types |
| `npm run db:migrate` | Run database migrations |
| `npm run db:studio` | Open Drizzle Studio (database UI) |
| `npm run check` | Run linter checks (Ultracite) |
| `npm run fix` | Auto-fix lint + formatting issues |
