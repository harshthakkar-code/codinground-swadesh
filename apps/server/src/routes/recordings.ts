import type { AppDb } from "@my-better-t-app/db";
import { chunks, recordings, transcriptions } from "@my-better-t-app/db/schema";
import { and, asc, desc, eq } from "drizzle-orm";
import { Hono } from "hono";

import type { Env } from "../types";

type AppEnv = { Bindings: Env };

function getDb(c: { get: (key: string) => unknown }): AppDb {
  return c.get("db" as never) as AppDb;
}

function runBackground(c: { executionCtx?: { waitUntil(p: Promise<unknown>): void } }, p: Promise<unknown>): void {
  try {
    if (c.executionCtx?.waitUntil) {
      c.executionCtx.waitUntil(p);
      return;
    }
  } catch {
    // executionCtx getter throws in non-Workers environments (e.g. Bun local dev)
  }
  p.catch(() => {});
}

const app = new Hono<AppEnv>();

app.get("/", async (c) => {
  const db = getDb(c);
  const allRecordings = await db
    .select()
    .from(recordings)
    .orderBy(desc(recordings.createdAt));
  return c.json({ recordings: allRecordings });
});

app.post("/", async (c) => {
  const db = getDb(c);
  const [recording] = await db
    .insert(recordings)
    .values({ status: "recording" })
    .returning();
  return c.json({ id: recording.id });
});

app.post("/upload", async (c) => {
  const db = getDb(c);
  const bucket = c.env.AUDIO_BUCKET;
  const formData = await c.req.formData();
  const file = formData.get("file") as File | null;

  if (!file) {
    return c.json({ error: "file is required" }, 400);
  }

  const [recording] = await db
    .insert(recordings)
    .values({ status: "transcribing" })
    .returning();

  const recordingId = recording.id;
  const ext = file.name.split(".").pop() ?? "wav";
  const fileName = `uploaded-audio.${ext}`;
  const arrayBuf = await file.arrayBuffer();

  await bucket.put(`${recordingId}/${fileName}`, arrayBuf);

  runBackground(c, diarizeUploadedFile(db, c.env, recordingId, arrayBuf, fileName));

  return c.json({ id: recordingId });
});

app.post("/:id/chunks", async (c) => {
  const db = getDb(c);
  const bucket = c.env.AUDIO_BUCKET;
  const recordingId = c.req.param("id");
  const formData = await c.req.formData();
  const file = formData.get("file") as File | null;
  const chunkIndexStr = formData.get("chunkIndex") as string | null;
  const durationStr = formData.get("duration") as string | null;

  if (!file || chunkIndexStr === null) {
    return c.json({ error: "file and chunkIndex are required" }, 400);
  }

  const chunkIndex = Number.parseInt(chunkIndexStr, 10);
  const duration = durationStr ? Number.parseFloat(durationStr) : 0;

  const arrayBuf = await file.arrayBuffer();
  const fileName = `chunk-${chunkIndex}.wav`;
  const r2Key = `${recordingId}/${fileName}`;

  await bucket.put(r2Key, arrayBuf);

  const [chunk] = await db
    .insert(chunks)
    .values({
      recordingId,
      chunkIndex,
      fileName,
      fileSize: arrayBuf.byteLength,
      duration,
      bucketPath: r2Key,
    })
    .returning();

  let transcriptionText = "";
  try {
    const transcribeForm = new FormData();
    transcribeForm.append(
      "file",
      new Blob([arrayBuf], { type: "audio/wav" }),
      fileName,
    );

    const resp = await fetch(`${c.env.TRANSCRIPTION_SERVICE_URL}/transcribe`, {
      method: "POST",
      body: transcribeForm,
    });

    if (resp.ok) {
      const result = (await resp.json()) as {
        text: string;
        segments: Array<{ start: number; end: number; text: string }>;
      };
      transcriptionText = result.text;

      for (const seg of result.segments) {
        await db.insert(transcriptions).values({
          recordingId,
          chunkIndex,
          startTime: seg.start + chunkIndex * duration,
          endTime: seg.end + chunkIndex * duration,
          text: seg.text,
          isFinal: false,
        });
      }
    }
  } catch {
    // Transcription service unavailable -- chunk is still acked
  }

  return c.json({
    ackId: chunk.id,
    chunkIndex,
    transcription: transcriptionText,
  });
});

app.patch("/:id/complete", async (c) => {
  const db = getDb(c);
  const recordingId = c.req.param("id");
  const body = await c.req.json<{ totalChunks: number; totalDuration: number }>();

  await db
    .update(recordings)
    .set({
      status: "transcribing",
      stoppedAt: new Date(),
      totalChunks: body.totalChunks,
      totalDuration: body.totalDuration,
    })
    .where(eq(recordings.id, recordingId));

  runBackground(c, diarizeRecording(db, c.env, recordingId, body.totalChunks));

  return c.json({ ok: true });
});

async function diarizeRecording(
  db: AppDb,
  env: Env,
  recordingId: string,
  totalChunks: number,
): Promise<void> {
  try {
    const chunkBuffers: ArrayBuffer[] = [];

    for (let i = 0; i < totalChunks; i++) {
      const obj = await env.AUDIO_BUCKET.get(`${recordingId}/chunk-${i}.wav`);
      if (!obj) throw new Error(`Chunk ${i} not found in R2`);
      chunkBuffers.push(await obj.arrayBuffer());
    }

    const concatenated = concatenateWavBuffers(chunkBuffers);

    await env.AUDIO_BUCKET.put(
      `${recordingId}/full-recording.wav`,
      concatenated,
    );

    const formData = new FormData();
    formData.append(
      "file",
      new Blob([concatenated], { type: "audio/wav" }),
      "full-recording.wav",
    );

    const resp = await fetch(`${env.TRANSCRIPTION_SERVICE_URL}/diarize`, {
      method: "POST",
      body: formData,
    });

    if (!resp.ok) {
      throw new Error(`Diarization failed: ${resp.status}`);
    }

    const result = (await resp.json()) as {
      segments: Array<{ speaker: string; start: number; end: number; text: string }>;
      speaker_count: number;
    };

    await db
      .delete(transcriptions)
      .where(
        and(eq(transcriptions.recordingId, recordingId), eq(transcriptions.isFinal, false)),
      );

    for (const seg of result.segments) {
      await db.insert(transcriptions).values({
        recordingId,
        speakerLabel: seg.speaker,
        startTime: seg.start,
        endTime: seg.end,
        text: seg.text,
        isFinal: true,
      });
    }

    await db
      .update(recordings)
      .set({
        status: "completed",
        speakerCount: result.speaker_count,
      })
      .where(eq(recordings.id, recordingId));
  } catch {
    await db
      .update(recordings)
      .set({ status: "completed" })
      .where(eq(recordings.id, recordingId));
  }
}

async function diarizeUploadedFile(
  db: AppDb,
  env: Env,
  recordingId: string,
  buffer: ArrayBuffer,
  fileName: string,
): Promise<void> {
  try {
    const formData = new FormData();
    formData.append(
      "file",
      new Blob([buffer], { type: "audio/wav" }),
      fileName,
    );

    const resp = await fetch(`${env.TRANSCRIPTION_SERVICE_URL}/diarize`, {
      method: "POST",
      body: formData,
    });

    if (!resp.ok) {
      throw new Error(`Diarization failed: ${resp.status}`);
    }

    const result = (await resp.json()) as {
      segments: Array<{ speaker: string; start: number; end: number; text: string }>;
      speaker_count: number;
    };

    for (const seg of result.segments) {
      await db.insert(transcriptions).values({
        recordingId,
        speakerLabel: seg.speaker,
        startTime: seg.start,
        endTime: seg.end,
        text: seg.text,
        isFinal: true,
      });
    }

    const totalDuration =
      result.segments.length > 0
        ? Math.max(...result.segments.map((s) => s.end))
        : 0;

    await db
      .update(recordings)
      .set({
        status: "completed",
        stoppedAt: new Date(),
        speakerCount: result.speaker_count,
        totalChunks: 1,
        totalDuration,
      })
      .where(eq(recordings.id, recordingId));
  } catch {
    await db
      .update(recordings)
      .set({ status: "failed" })
      .where(eq(recordings.id, recordingId));
  }
}

function concatenateWavBuffers(buffers: ArrayBuffer[]): ArrayBuffer {
  if (buffers.length === 0) return new ArrayBuffer(0);

  const WAV_HEADER_SIZE = 44;
  let dataSize = 0;
  for (let i = 0; i < buffers.length; i++) {
    dataSize += i === 0 ? buffers[i].byteLength - WAV_HEADER_SIZE : buffers[i].byteLength;
  }

  const header = new Uint8Array(WAV_HEADER_SIZE);
  header.set(new Uint8Array(buffers[0], 0, WAV_HEADER_SIZE));

  const view = new DataView(header.buffer);
  // RIFF chunk size
  view.setUint32(4, 36 + dataSize, true);
  // data sub-chunk size
  view.setUint32(40, dataSize, true);

  const result = new Uint8Array(WAV_HEADER_SIZE + dataSize);
  result.set(header, 0);

  let offset = WAV_HEADER_SIZE;
  for (let i = 0; i < buffers.length; i++) {
    const start = i === 0 ? WAV_HEADER_SIZE : 0;
    const src = new Uint8Array(buffers[i], start);
    result.set(src, offset);
    offset += src.byteLength;
  }

  return result.buffer;
}

app.get("/:id/status", async (c) => {
  const db = getDb(c);
  const recordingId = c.req.param("id");

  const [recording] = await db
    .select()
    .from(recordings)
    .where(eq(recordings.id, recordingId));

  if (!recording) {
    return c.json({ error: "Recording not found" }, 404);
  }

  const ackedChunks = await db
    .select({ chunkIndex: chunks.chunkIndex })
    .from(chunks)
    .where(eq(chunks.recordingId, recordingId))
    .orderBy(asc(chunks.chunkIndex));

  return c.json({
    recording: {
      id: recording.id,
      status: recording.status,
      totalChunks: recording.totalChunks,
    },
    ackedChunkIndices: ackedChunks.map((row) => row.chunkIndex),
  });
});

app.post("/:id/reconcile", async (c) => {
  const db = getDb(c);
  const bucket = c.env.AUDIO_BUCKET;
  const recordingId = c.req.param("id");
  const formData = await c.req.formData();
  const file = formData.get("file") as File | null;
  const chunkIndexStr = formData.get("chunkIndex") as string | null;
  const durationStr = formData.get("duration") as string | null;

  if (!file || chunkIndexStr === null) {
    return c.json({ error: "file and chunkIndex are required" }, 400);
  }

  const chunkIndex = Number.parseInt(chunkIndexStr, 10);
  const duration = durationStr ? Number.parseFloat(durationStr) : 0;

  const arrayBuf = await file.arrayBuffer();
  const fileName = `chunk-${chunkIndex}.wav`;
  const r2Key = `${recordingId}/${fileName}`;

  await bucket.put(r2Key, arrayBuf);

  const [chunk] = await db
    .insert(chunks)
    .values({
      recordingId,
      chunkIndex,
      fileName,
      fileSize: arrayBuf.byteLength,
      duration,
      bucketPath: r2Key,
    })
    .returning();

  return c.json({ ackId: chunk.id, chunkIndex });
});

app.get("/:id/transcript", async (c) => {
  const db = getDb(c);
  const recordingId = c.req.param("id");

  const [recording] = await db
    .select()
    .from(recordings)
    .where(eq(recordings.id, recordingId));

  if (!recording) {
    return c.json({ error: "Recording not found" }, 404);
  }

  const segments = await db
    .select()
    .from(transcriptions)
    .where(eq(transcriptions.recordingId, recordingId))
    .orderBy(asc(transcriptions.startTime));

  const hasFinal = segments.some((s) => s.isFinal);
  const filtered = hasFinal ? segments.filter((s) => s.isFinal) : segments;

  return c.json({
    recordingId,
    status: recording.status,
    speakerCount: recording.speakerCount,
    isFinal: hasFinal,
    segments: filtered.map((s) => ({
      speaker: s.speakerLabel,
      start: s.startTime,
      end: s.endTime,
      text: s.text,
    })),
  });
});

export default app;
