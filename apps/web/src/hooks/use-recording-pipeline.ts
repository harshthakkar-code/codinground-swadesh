"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import { env } from "@my-better-t-app/env/web"

import { writeChunk as opfsWrite, clearRecording, listRecordings, listChunks, readChunk as opfsRead, writeMetadata } from "@/lib/opfs-storage"
import { UploadQueue, type ChunkEntry } from "@/lib/upload-queue"
import { useRecorder, type WavChunk } from "./use-recorder"

export interface TranscriptionSegment {
  speaker?: string
  start: number
  end: number
  text: string
}

export type PipelineStatus =
  | "idle"
  | "requesting"
  | "recording"
  | "paused"
  | "uploading"
  | "transcribing"
  | "completed"

const SERVER_URL = env.NEXT_PUBLIC_SERVER_URL

export function useRecordingPipeline(options: { chunkDuration?: number; deviceId?: string } = {}) {
  const { chunkDuration = 5, deviceId } = options

  const [pipelineStatus, setPipelineStatus] = useState<PipelineStatus>("idle")
  const [recordingId, setRecordingId] = useState<string | null>(null)
  const [uploadEntries, setUploadEntries] = useState<ChunkEntry[]>([])
  const [liveTranscript, setLiveTranscript] = useState<string[]>([])
  const [finalTranscript, setFinalTranscript] = useState<TranscriptionSegment[]>([])
  const [speakerCount, setSpeakerCount] = useState(0)
  const [diarizationError, setDiarizationError] = useState<string | null>(null)

  const queueRef = useRef<UploadQueue | null>(null)
  const sseRef = useRef<EventSource | null>(null)
  const recordingIdRef = useRef<string | null>(null)

  const handleChunk = useCallback(async (chunk: WavChunk) => {
    const id = recordingIdRef.current
    if (!id) return

    await opfsWrite(id, chunk.chunkIndex, chunk.blob)

    queueRef.current?.enqueue(chunk.chunkIndex, chunk.blob, chunk.duration)
  }, [])

  const recorder = useRecorder({
    chunkDuration,
    deviceId,
    onChunk: handleChunk,
  })

  // Sync recorder status to pipeline
  useEffect(() => {
    if (recorder.status === "recording") {
      setPipelineStatus("recording")
    } else if (recorder.status === "paused") {
      setPipelineStatus("paused")
    } else if (recorder.status === "requesting") {
      setPipelineStatus("requesting")
    }
  }, [recorder.status])

  const connectSSE = useCallback((id: string) => {
    const es = new EventSource(`${SERVER_URL}/api/recordings/${id}/transcript/stream`)

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data)

        if (data.type === "transcription" && data.text) {
          setLiveTranscript((prev) => [...prev, data.text])
        }

        if (data.type === "diarization_complete") {
          setFinalTranscript(data.segments ?? [])
          setSpeakerCount(data.speakerCount ?? 0)
          setPipelineStatus("completed")
          es.close()
        }

        if (data.type === "diarization_error") {
          setDiarizationError(data.error ?? "Diarization failed")
          setPipelineStatus("completed")
          es.close()
        }

        if (data.type === "status" && data.status === "transcribing") {
          setPipelineStatus("transcribing")
        }
      } catch {
        // Ignore malformed SSE data
      }
    }

    sseRef.current = es
  }, [])

  const start = useCallback(async () => {
    setLiveTranscript([])
    setFinalTranscript([])
    setSpeakerCount(0)
    setDiarizationError(null)

    try {
      const resp = await fetch(`${SERVER_URL}/api/recordings`, {
        method: "POST",
      })
      const { id } = (await resp.json()) as { id: string }

      setRecordingId(id)
      recordingIdRef.current = id

      const queue = new UploadQueue(SERVER_URL, id)
      queue.onUpdate(setUploadEntries)
      queueRef.current = queue

      connectSSE(id)

      await recorder.start()
    } catch {
      setPipelineStatus("idle")
    }
  }, [recorder, connectSSE])

  const stop = useCallback(async () => {
    recorder.stop()
    setPipelineStatus("uploading")

    const id = recordingIdRef.current
    if (!id) return

    await writeMetadata(id, {
      totalChunks: recorder.chunks.length,
      totalDuration: recorder.elapsed,
    })

    // Wait for uploads to finish (poll every 500ms)
    const queue = queueRef.current
    if (queue) {
      await new Promise<void>((resolve) => {
        const check = () => {
          if (queue.getAckedCount() >= queue.getTotalCount()) {
            resolve()
          } else {
            setTimeout(check, 500)
          }
        }
        check()
      })
    }

    try {
      await fetch(`${SERVER_URL}/api/recordings/${id}/complete`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          totalChunks: recorder.chunks.length,
          totalDuration: recorder.elapsed,
        }),
      })
      setPipelineStatus("transcribing")
    } catch {
      setPipelineStatus("completed")
    }
  }, [recorder])

  const pause = useCallback(() => {
    recorder.pause()
  }, [recorder])

  const resume = useCallback(() => {
    recorder.resume()
  }, [recorder])

  const reset = useCallback(() => {
    sseRef.current?.close()
    queueRef.current?.abort()
    if (recordingIdRef.current) {
      clearRecording(recordingIdRef.current)
    }
    setRecordingId(null)
    recordingIdRef.current = null
    setUploadEntries([])
    setLiveTranscript([])
    setFinalTranscript([])
    setSpeakerCount(0)
    setDiarizationError(null)
    setPipelineStatus("idle")
    recorder.clearChunks()
  }, [recorder])

  // Reconciliation on mount: check for unfinished recordings in OPFS
  useEffect(() => {
    const reconcile = async () => {
      const ids = await listRecordings()
      for (const id of ids) {
        try {
          const resp = await fetch(`${SERVER_URL}/api/recordings/${id}/status`)
          if (!resp.ok) {
            await clearRecording(id)
            continue
          }

          const data = (await resp.json()) as {
            recording: { status: string; totalChunks: number | null }
            ackedChunkIndices: number[]
          }

          if (data.recording.status === "completed") {
            await clearRecording(id)
            continue
          }

          const opfsChunks = await listChunks(id)
          const ackedSet = new Set(data.ackedChunkIndices)
          const missing = opfsChunks.filter((idx) => !ackedSet.has(idx))

          if (missing.length > 0) {
            const queue = new UploadQueue(SERVER_URL, id)
            for (const idx of missing) {
              const blob = await opfsRead(id, idx)
              if (blob) {
                queue.enqueue(idx, blob, chunkDuration)
              }
            }
          }
        } catch {
          // Skip this recording
        }
      }
    }

    reconcile()
  }, [chunkDuration])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      sseRef.current?.close()
      queueRef.current?.abort()
    }
  }, [])

  return {
    pipelineStatus,
    recordingId,
    recorderStatus: recorder.status,
    chunks: recorder.chunks,
    elapsed: recorder.elapsed,
    stream: recorder.stream,
    uploadEntries,
    liveTranscript,
    finalTranscript,
    speakerCount,
    diarizationError,
    start,
    stop,
    pause,
    resume,
    reset,
    ackedCount: uploadEntries.filter((e) => e.status === "acked").length,
    totalChunks: uploadEntries.length,
  }
}
