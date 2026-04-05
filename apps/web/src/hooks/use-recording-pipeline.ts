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
const POLL_INTERVAL_MS = 3000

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
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const recordingIdRef = useRef<string | null>(null)
  const pollingActiveRef = useRef(false)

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

  useEffect(() => {
    if (recorder.status === "recording") {
      setPipelineStatus("recording")
    } else if (recorder.status === "paused") {
      setPipelineStatus("paused")
    } else if (recorder.status === "requesting") {
      setPipelineStatus("requesting")
    }
  }, [recorder.status])

  const stopPolling = useCallback(() => {
    pollingActiveRef.current = false
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const startPolling = useCallback((id: string) => {
    pollingActiveRef.current = true

    const poll = async () => {
      if (!pollingActiveRef.current) return

      try {
        const resp = await fetch(`${SERVER_URL}/api/recordings/${id}/transcript`)
        if (!resp.ok) return

        const data = (await resp.json()) as {
          status: string
          speakerCount: number | null
          isFinal: boolean
          segments: Array<{ speaker?: string; start: number; end: number; text: string }>
        }

        if (data.isFinal && data.segments.length > 0) {
          setFinalTranscript(data.segments)
          setSpeakerCount(data.speakerCount ?? 0)
          setPipelineStatus("completed")
          stopPolling()
          return
        }

        if (data.status === "completed" && !data.isFinal) {
          setDiarizationError("Speaker identification unavailable")
          setPipelineStatus("completed")
          stopPolling()
          return
        }

        if (data.status === "failed") {
          setDiarizationError("Processing failed")
          setPipelineStatus("completed")
          stopPolling()
          return
        }

        if (data.status === "transcribing") {
          setPipelineStatus("transcribing")
        }
      } catch {
        // Polling failed, will retry
      }

      if (pollingActiveRef.current) {
        pollTimerRef.current = setTimeout(poll, POLL_INTERVAL_MS)
      }
    }

    pollTimerRef.current = setTimeout(poll, POLL_INTERVAL_MS)
  }, [stopPolling])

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
      queue.onTranscription((_chunkIndex, text) => {
        setLiveTranscript((prev) => [...prev, text])
      })
      queueRef.current = queue

      startPolling(id)

      await recorder.start()
    } catch {
      setPipelineStatus("idle")
    }
  }, [recorder, startPolling])

  const stop = useCallback(async () => {
    recorder.stop()
    setPipelineStatus("uploading")

    const id = recordingIdRef.current
    if (!id) return

    await writeMetadata(id, {
      totalChunks: recorder.chunks.length,
      totalDuration: recorder.elapsed,
    })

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
    stopPolling()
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
  }, [recorder, stopPolling])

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

  useEffect(() => {
    return () => {
      stopPolling()
      queueRef.current?.abort()
    }
  }, [stopPolling])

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
