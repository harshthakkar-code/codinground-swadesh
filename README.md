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
Browser (Next.js)                    Server (Hono)                    Python Service (FastAPI)
┌──────────────────┐                ┌──────────────────┐             ┌──────────────────┐
│  Record audio    │  chunks/upload │  Store audio     │  /transcribe│  Faster-Whisper  │
│  Store in OPFS   │───────────────>│  (local fs / R2) │────────────>│  (real-time)     │
│  Upload chunks   │                │  Ack in Postgres │             │                  │
│  Poll for text   │<── polling ────│                  │  /diarize   │  diarize lib     │
│  Upload files    │                │  Concatenate WAV │────────────>│  (speaker ID)    │
└──────────────────┘                └──────────────────┘             └──────────────────┘
                                           │
                                    ┌──────┴──────┐
                                    │  PostgreSQL  │
                                    │  (Neon)      │
                                    └─────────────┘
```

**Local dev** uses Bun + local filesystem for fast iteration.
**Production** deploys to Cloudflare Workers + R2 + Cloudflare Pages.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Next.js 16 (App Router), React 19, Tailwind CSS 4, shadcn/ui |
| Backend API | Hono (Bun locally, Cloudflare Workers in production) |
| Database | PostgreSQL (Neon serverless) with Drizzle ORM |
| Audio Storage | Local filesystem (dev) / Cloudflare R2 (production) |
| Transcription | Faster-Whisper (local, free) |
| Speaker Diarization | `diarize` library (local, no API keys) |
| Python Service | FastAPI + Uvicorn |
| Monorepo | Turborepo, npm workspaces |

## Prerequisites

- **Node.js** >= 18 and **npm** >= 10
- **Bun** runtime (for local backend dev)
- **Python** >= 3.9 (for the transcription service)
- **ffmpeg** (required by Faster-Whisper)
- A **PostgreSQL** database (we use [Neon](https://neon.tech) free tier)

## Getting Started (Local Development)

### 1. Clone and install

```bash
git clone <repo-url>
cd Swades-AI-Hackathon
npm install
```

### 2. Set up environment variables

Copy the example files and fill in your values:

```bash
cp apps/server/.env.example apps/server/.env
cp apps/web/.env.example apps/web/.env
cp services/transcription/.env.example services/transcription/.env
```

**`apps/server/.env`** — required values:

```env
DATABASE_URL=postgresql://user:password@host:5432/dbname?sslmode=require
CORS_ORIGIN=http://localhost:3001
NODE_ENV=development
TRANSCRIPTION_SERVICE_URL=http://localhost:8000
```

**`apps/web/.env`** — required values:

```env
NEXT_PUBLIC_SERVER_URL=http://localhost:8787
```

### 3. Set up the database

Create a free PostgreSQL database at [neon.tech](https://neon.tech) and paste the connection string into `apps/server/.env` as `DATABASE_URL`.

Push the schema:

```bash
npm run db:push
```

### 4. Set up the Python transcription service

```bash
cd services/transcription
python3 -m venv venv
source venv/bin/activate    # On Windows: venv\Scripts\activate
pip install -r requirements.txt
```

### 5. Start all services

You need three terminals:

**Terminal 1 — Transcription service** (port 8000):

```bash
cd services/transcription
source venv/bin/activate
python3 main.py
```

On first run it downloads the Whisper model (~150 MB for `base`).

**Terminal 2 — Backend API** (port 8787):

```bash
cd apps/server
bun run --hot src/index.local.ts
```

This runs the Hono server on Bun with local filesystem storage (audio chunks are saved to `apps/server/uploads/`). Much faster than `wrangler dev`.

**Terminal 3 — Frontend** (port 3001):

```bash
cd apps/web
NEXT_PUBLIC_SERVER_URL=http://localhost:8787 npm run dev
```

### 6. Open the app

Visit [http://localhost:3001](http://localhost:3001).

### Quick start summary

```bash
# Terminal 1 — Python transcription
cd services/transcription && source venv/bin/activate && python3 main.py

# Terminal 2 — Backend API (Bun + local filesystem)
cd apps/server && bun run --hot src/index.local.ts

# Terminal 3 — Frontend
cd apps/web && NEXT_PUBLIC_SERVER_URL=http://localhost:8787 npm run dev
```

### Alternative: Wrangler dev (closer to production)

If you want to test with the Workers runtime and local R2 simulation:

```bash
# Copy server env to .dev.vars (wrangler reads this file)
cp apps/server/.env apps/server/.dev.vars

# Start wrangler dev instead of bun
cd apps/server && npm run dev
```

## Production Deployment (Cloudflare)

The app deploys to Cloudflare's free tier:

| Service | Platform |
|---------|----------|
| Frontend | Cloudflare Pages (via `@opennextjs/cloudflare`) |
| Backend API | Cloudflare Workers |
| Audio Storage | Cloudflare R2 |
| Database | Neon (free tier PostgreSQL) |
| Transcription | HuggingFace Spaces (Docker) or self-hosted |

### Deploy the backend

```bash
cd apps/server

# Set secrets
npx wrangler secret put DATABASE_URL
npx wrangler secret put CORS_ORIGIN
npx wrangler secret put TRANSCRIPTION_SERVICE_URL

# Deploy
npx wrangler deploy
```

### Deploy the frontend

```bash
cd apps/web
npm run deploy
```

### Create the R2 bucket

```bash
npx wrangler r2 bucket create recording-chunks
```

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

## Database Schema

Three tables managed by Drizzle ORM:

- **recordings** — id, status (`recording` / `uploading` / `transcribing` / `completed` / `failed`), timestamps, duration, speaker count
- **chunks** — id, recording reference, chunk index, file path, size, duration, ack timestamp
- **transcriptions** — id, recording reference, speaker label, start/end time, text, `isFinal` flag

## Project Structure

```
Swades-AI-Hackathon/
├── apps/
│   ├── web/                        # Next.js frontend
│   │   ├── src/
│   │   │   ├── app/                # Pages (home, recorder, recording detail)
│   │   │   ├── hooks/              # useRecorder, useRecordingPipeline
│   │   │   ├── lib/                # OPFS storage, upload queue
│   │   │   └── components/         # UI components (header, waveform)
│   │   ├── wrangler.jsonc          # Cloudflare Pages config
│   │   └── .env.example
│   └── server/                     # Hono API server
│       ├── src/
│       │   ├── index.ts            # Workers entry point (production)
│       │   ├── index.local.ts      # Bun entry point (local dev, filesystem storage)
│       │   ├── local-bucket.ts     # Filesystem adapter matching R2 API
│       │   ├── types.ts            # Cloudflare Worker bindings
│       │   └── routes/             # API route handlers
│       ├── wrangler.toml           # Cloudflare Workers config
│       └── .env.example
├── packages/
│   ├── ui/                         # Shared shadcn/ui components
│   ├── db/                         # Drizzle ORM schema & config (Neon driver)
│   ├── env/                        # Type-safe env validation (Zod + t3-env)
│   └── config/                     # Shared TypeScript config
└── services/
    └── transcription/              # Python FastAPI service
        ├── main.py                 # Transcription + diarization endpoints
        ├── requirements.txt        # Python dependencies
        ├── Dockerfile              # Container build (for HuggingFace Spaces)
        └── .env.example
```

## Available Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start web + server via Turborepo (uses wrangler for server) |
| `npm run build` | Build all apps |
| `npm run dev:web` | Start only the web app |
| `npm run dev:server` | Start only the server (wrangler dev) |
| `npm run check-types` | TypeScript type checking |
| `npm run db:push` | Push schema changes to database |
| `npm run db:generate` | Generate Drizzle migrations |
| `npm run db:migrate` | Run database migrations |
| `npm run db:studio` | Open Drizzle Studio (database UI) |
| `npm run check` | Run linter checks (Ultracite / Oxlint) |
| `npm run fix` | Auto-fix lint + formatting issues |

### Server-specific scripts

| Command | Description |
|---------|-------------|
| `bun run --hot src/index.local.ts` | Local dev with Bun + filesystem (fast) |
| `npm run dev` (in `apps/server`) | Local dev with wrangler + local R2 simulation |
| `npm run deploy` (in `apps/server`) | Deploy to Cloudflare Workers |

## Environment Variables Reference

### `apps/server/.env`

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | PostgreSQL connection string (Neon recommended) |
| `CORS_ORIGIN` | Yes | Allowed frontend origin (e.g. `http://localhost:3001`) |
| `NODE_ENV` | No | `development` / `production` / `test` (default: `development`) |
| `TRANSCRIPTION_SERVICE_URL` | No | Python service URL (default: `http://localhost:8000`) |

### `apps/web/.env`

| Variable | Required | Description |
|----------|----------|-------------|
| `NEXT_PUBLIC_SERVER_URL` | Yes | Backend API URL (e.g. `http://localhost:8787`) |

### `services/transcription/.env`

| Variable | Required | Description |
|----------|----------|-------------|
| `WHISPER_MODEL_SIZE` | No | Model size: `tiny`, `base`, `small`, `medium`, `large-v3` (default: `base`) |
| `WHISPER_DEVICE` | No | `cpu` or `cuda` (default: `cpu`) |
| `WHISPER_COMPUTE_TYPE` | No | `int8`, `float16`, `float32` (default: `int8`) |
| `PORT` | No | Server port (default: `8000`) |
