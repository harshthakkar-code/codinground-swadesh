import { db } from "@my-better-t-app/db";
import { chunks, recordings, transcriptions } from "@my-better-t-app/db/schema";
import { env } from "@my-better-t-app/env/server";
import { and, asc, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const UPLOADS_DIR = join(import.meta.dir ?? process.cwd(), "..", "..", "uploads");

const sseClients = new Map<string, Array<(data: string) => void>>();

function notifySSE(recordingId: string, payload: unknown): void {
  const listeners = sseClients.get(recordingId);
  if (!listeners) return;
  const data = JSON.stringify(payload);
  for (const send of listeners) {
    send(data);
  }
}

const app = new Hono();

app.get("/", async (c) => {
  const allRecordings = await db
    .select()
    .from(recordings)
    .orderBy(desc(recordings.createdAt));
  return c.json({ recordings: allRecordings });
});

app.post("/", async (c) => {
  const [recording] = await db
    .insert(recordings)
    .values({ status: "recording" })
    .returning();
  return c.json({ id: recording.id });
});

app.post("/upload", async (c) => {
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
  const dir = join(UPLOADS_DIR, recordingId);
  await mkdir(dir, { recursive: true });

  const ext = file.name.split(".").pop() ?? "wav";
  const fileName = `uploaded-audio.${ext}`;
  const arrayBuf = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  const filePath = join(dir, fileName);
  await writeFile(filePath, buffer);

  // Background: run diarization on the uploaded file
  diarizeUploadedFile(recordingId, buffer, fileName).catch(() => {});

  return c.json({ id: recordingId });
});

app.post("/:id/chunks", async (c) => {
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

  const dir = join(UPLOADS_DIR, recordingId);
  await mkdir(dir, { recursive: true });

  const arrayBuf = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  const fileName = `chunk-${chunkIndex}.wav`;
  const filePath = join(dir, fileName);
  await writeFile(filePath, buffer);

  const [chunk] = await db
    .insert(chunks)
    .values({
      recordingId,
      chunkIndex,
      fileName,
      fileSize: buffer.length,
      duration,
      bucketPath: filePath,
    })
    .returning();

  let transcriptionText = "";
  try {
    const transcribeForm = new FormData();
    transcribeForm.append("file", new Blob([buffer], { type: "audio/wav" }), fileName);

    const resp = await fetch(`${env.TRANSCRIPTION_SERVICE_URL}/transcribe`, {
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

      notifySSE(recordingId, {
        type: "transcription",
        chunkIndex,
        text: transcriptionText,
        segments: result.segments,
      });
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

  notifySSE(recordingId, { type: "status", status: "transcribing" });

  // Background: concatenate chunks and run diarization
  diarizeRecording(recordingId, body.totalChunks).catch(() => {
    // logged inside
  });

  return c.json({ ok: true });
});

async function diarizeRecording(recordingId: string, totalChunks: number): Promise<void> {
  try {
    const dir = join(UPLOADS_DIR, recordingId);
    const chunkBuffers: Buffer[] = [];

    for (let i = 0; i < totalChunks; i++) {
      const filePath = join(dir, `chunk-${i}.wav`);
      const buf = await readFile(filePath);
      // Skip WAV headers (44 bytes) for all chunks except the first
      chunkBuffers.push(i === 0 ? buf : buf.subarray(44));
    }

    // Rebuild WAV header for concatenated audio
    const concatenated = concatenateWavBuffers(chunkBuffers);
    const fullPath = join(dir, "full-recording.wav");
    await writeFile(fullPath, concatenated);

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

    // Clear non-final transcriptions and insert diarized ones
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

    notifySSE(recordingId, {
      type: "diarization_complete",
      speakerCount: result.speaker_count,
      segments: result.segments,
    });
  } catch (err) {
    await db
      .update(recordings)
      .set({ status: "completed" })
      .where(eq(recordings.id, recordingId));

    notifySSE(recordingId, {
      type: "diarization_error",
      error: err instanceof Error ? err.message : "Unknown error",
    });
  }
}

async function diarizeUploadedFile(
  recordingId: string,
  buffer: Buffer,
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

function concatenateWavBuffers(buffers: Buffer[]): Buffer {
  if (buffers.length === 0) return Buffer.alloc(0);

  let dataSize = 0;
  for (const buf of buffers) {
    dataSize += buf === buffers[0] ? buf.length - 44 : buf.length;
  }

  const header = Buffer.alloc(44);
  buffers[0].copy(header, 0, 0, 44);

  // Update RIFF chunk size
  header.writeUInt32LE(36 + dataSize, 4);
  // Update data sub-chunk size
  header.writeUInt32LE(dataSize, 40);

  const result = Buffer.alloc(44 + dataSize);
  header.copy(result, 0);

  let offset = 44;
  for (const buf of buffers) {
    const start = buf === buffers[0] ? 44 : 0;
    buf.copy(result, offset, start);
    offset += buf.length - start;
  }

  return result;
}

app.get("/:id/status", async (c) => {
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

  const dir = join(UPLOADS_DIR, recordingId);
  await mkdir(dir, { recursive: true });

  const arrayBuf = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  const fileName = `chunk-${chunkIndex}.wav`;
  const filePath = join(dir, fileName);
  await writeFile(filePath, buffer);

  const [chunk] = await db
    .insert(chunks)
    .values({
      recordingId,
      chunkIndex,
      fileName,
      fileSize: buffer.length,
      duration,
      bucketPath: filePath,
    })
    .returning();

  return c.json({ ackId: chunk.id, chunkIndex });
});

app.get("/:id/transcript", async (c) => {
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

app.get("/:id/transcript/stream", (c) => {
  const recordingId = c.req.param("id");

  return streamSSE(c, async (stream) => {
    const send = (data: string) => {
      stream.writeSSE({ data }).catch(() => {});
    };

    if (!sseClients.has(recordingId)) {
      sseClients.set(recordingId, []);
    }
    sseClients.get(recordingId)!.push(send);

    await stream.writeSSE({ data: JSON.stringify({ type: "connected" }) });

    stream.onAbort(() => {
      const listeners = sseClients.get(recordingId);
      if (listeners) {
        const idx = listeners.indexOf(send);
        if (idx !== -1) listeners.splice(idx, 1);
        if (listeners.length === 0) sseClients.delete(recordingId);
      }
    });

    // Keep alive
    while (true) {
      await stream.writeSSE({ data: JSON.stringify({ type: "ping" }) });
      await stream.sleep(15000);
    }
  });
});

export default app;
