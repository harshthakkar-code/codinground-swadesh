"use client"

import { useCallback, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Download, Mic, Pause, Play, RotateCcw, Square, Upload } from "lucide-react"
import { env } from "@my-better-t-app/env/web"

import { Button } from "@my-better-t-app/ui/components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@my-better-t-app/ui/components/card"
import { LiveWaveform } from "@/components/ui/live-waveform"
import { useRecordingPipeline, type TranscriptionSegment } from "@/hooks/use-recording-pipeline"

function formatTime(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  const ms = Math.floor((seconds % 1) * 10)
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${ms}`
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${ms}`
}

function formatTimestamp(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
}

function statusLabel(status: string): string {
  switch (status) {
    case "idle": return "Ready"
    case "requesting": return "Requesting mic..."
    case "recording": return "Recording"
    case "paused": return "Paused"
    case "uploading": return "Uploading chunks..."
    case "transcribing": return "Transcribing & identifying speakers..."
    case "completed": return "Complete"
    default: return status
  }
}

function statusColor(status: string): string {
  switch (status) {
    case "recording": return "text-red-500"
    case "paused": return "text-yellow-500"
    case "uploading":
    case "transcribing": return "text-blue-500"
    case "completed": return "text-green-500"
    default: return "text-muted-foreground"
  }
}

function downloadTranscript(segments: TranscriptionSegment[]): void {
  const lines = segments.map(
    (s) =>
      `${s.speaker ?? "Speaker"} [${formatTimestamp(s.start)} - ${formatTimestamp(s.end)}]: ${s.text}`,
  )
  const blob = new Blob([lines.join("\n")], { type: "text/plain" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = "transcript.txt"
  a.click()
  URL.revokeObjectURL(url)
}

const ACCEPTED_AUDIO = ".wav,.mp3,.flac,.ogg,.m4a,.webm"

export default function RecorderPage() {
  const router = useRouter()
  const transcriptEndRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)

  const handleFileUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0]
      if (!file) return

      setUploading(true)
      try {
        const formData = new FormData()
        formData.append("file", file)

        const resp = await fetch(
          `${env.NEXT_PUBLIC_SERVER_URL}/api/recordings/upload`,
          { method: "POST", body: formData },
        )

        if (!resp.ok) throw new Error("Upload failed")

        const { id } = (await resp.json()) as { id: string }
        router.push(`/recordings/${id}`)
      } catch {
        setUploading(false)
      }

      if (fileInputRef.current) {
        fileInputRef.current.value = ""
      }
    },
    [router],
  )

  const {
    pipelineStatus,
    recorderStatus,
    elapsed,
    stream,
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
    ackedCount,
    totalChunks,
  } = useRecordingPipeline({ chunkDuration: 5 })

  const isRecording = recorderStatus === "recording"
  const isPaused = recorderStatus === "paused"
  const isActive = isRecording || isPaused

  const handlePrimary = useCallback(() => {
    if (isActive) {
      stop()
    } else {
      start()
    }
  }, [isActive, stop, start])

  const showLiveTranscript =
    pipelineStatus === "recording" ||
    pipelineStatus === "paused" ||
    pipelineStatus === "uploading" ||
    pipelineStatus === "transcribing"

  const showFinalTranscript = pipelineStatus === "completed" && finalTranscript.length > 0

  return (
    <div className="container mx-auto flex max-w-2xl flex-col items-center gap-4 px-4 py-6">
      {/* Recorder Card */}
      <Card className="w-full">
        <CardHeader className="pb-3">
          <CardTitle>Recorder</CardTitle>
          <CardDescription>16 kHz / 16-bit PCM WAV — chunked every 5s</CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          {/* Waveform */}
          <div className="overflow-hidden rounded-sm border border-border/50 bg-muted/20 text-foreground">
            <LiveWaveform
              active={isRecording}
              processing={isPaused}
              stream={stream}
              height={80}
              barWidth={3}
              barGap={1}
              barRadius={2}
              sensitivity={1.8}
              smoothingTimeConstant={0.85}
              fadeEdges
              fadeWidth={32}
              mode="static"
            />
          </div>

          {/* Timer */}
          <div className="text-center font-mono text-3xl tabular-nums tracking-tight">
            {formatTime(elapsed)}
          </div>

          {/* Status */}
          <div className={`text-center text-sm font-medium ${statusColor(pipelineStatus)}`}>
            {statusLabel(pipelineStatus)}
          </div>

          {/* Upload progress */}
          {totalChunks > 0 && (
            <div className="text-center text-xs text-muted-foreground">
              Chunks: {ackedCount} / {totalChunks} uploaded
              {uploadEntries.some((e) => e.status === "failed") && (
                <span className="ml-2 text-red-500">
                  ({uploadEntries.filter((e) => e.status === "failed").length} failed)
                </span>
              )}
            </div>
          )}

          {/* Controls */}
          <div className="flex items-center justify-center gap-3">
            <Button
              size="lg"
              variant={isActive ? "destructive" : "default"}
              className="gap-2 px-5"
              onClick={handlePrimary}
              disabled={
                uploading ||
                recorderStatus === "requesting" ||
                pipelineStatus === "uploading" ||
                pipelineStatus === "transcribing"
              }
            >
              {isActive ? (
                <>
                  <Square className="size-4" />
                  Stop
                </>
              ) : (
                <>
                  <Mic className="size-4" />
                  {recorderStatus === "requesting" ? "Requesting..." : "Record"}
                </>
              )}
            </Button>

            {!isActive && pipelineStatus !== "completed" && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED_AUDIO}
                  className="hidden"
                  onChange={handleFileUpload}
                />
                <Button
                  size="lg"
                  variant="outline"
                  className="gap-2"
                  disabled={uploading || pipelineStatus === "uploading" || pipelineStatus === "transcribing"}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className="size-4" />
                  {uploading ? "Uploading..." : "Upload Audio"}
                </Button>
              </>
            )}

            {isActive && (
              <Button
                size="lg"
                variant="outline"
                className="gap-2"
                onClick={isPaused ? resume : pause}
              >
                {isPaused ? (
                  <>
                    <Play className="size-4" />
                    Resume
                  </>
                ) : (
                  <>
                    <Pause className="size-4" />
                    Pause
                  </>
                )}
              </Button>
            )}

            {pipelineStatus === "completed" && (
              <Button size="lg" variant="outline" className="gap-2" onClick={reset}>
                <RotateCcw className="size-4" />
                New Recording
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Live Transcript */}
      {showLiveTranscript && liveTranscript.length > 0 && (
        <Card className="w-full">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Live Transcription</CardTitle>
            <CardDescription>Real-time preview (speaker labels added after recording)</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="max-h-64 overflow-y-auto rounded border border-border/50 bg-muted/20 p-3 font-mono text-sm leading-relaxed">
              {liveTranscript.map((text, i) => (
                <span key={`live-${i.toString()}`}>{text} </span>
              ))}
              <div ref={transcriptEndRef} />
            </div>
          </CardContent>
        </Card>
      )}

      {/* Final Transcript with Speakers */}
      {showFinalTranscript && (
        <Card className="w-full">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base">Transcript</CardTitle>
                <CardDescription>
                  {speakerCount} speaker{speakerCount !== 1 ? "s" : ""} identified
                </CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => downloadTranscript(finalTranscript)}
              >
                <Download className="size-3" />
                Export
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="flex max-h-96 flex-col gap-2 overflow-y-auto">
              {finalTranscript.map((seg, i) => (
                <div
                  key={`seg-${i.toString()}`}
                  className="rounded border border-border/50 bg-muted/20 px-3 py-2"
                >
                  <div className="mb-1 flex items-baseline gap-2">
                    <span className="text-xs font-semibold text-primary">
                      {seg.speaker ?? "Speaker"}
                    </span>
                    <span className="text-[10px] tabular-nums text-muted-foreground">
                      {formatTimestamp(seg.start)} – {formatTimestamp(seg.end)}
                    </span>
                  </div>
                  <p className="text-sm leading-relaxed">{seg.text}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Diarization error */}
      {diarizationError && (
        <Card className="w-full border-yellow-500/50">
          <CardContent className="py-3">
            <p className="text-sm text-yellow-600">
              Speaker identification unavailable: {diarizationError}
            </p>
            {liveTranscript.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                The live transcription above is still available.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {/* Live transcript fallback when diarization fails */}
      {pipelineStatus === "completed" && finalTranscript.length === 0 && liveTranscript.length > 0 && (
        <Card className="w-full">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base">Transcript</CardTitle>
                <CardDescription>Without speaker labels</CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => {
                  const blob = new Blob([liveTranscript.join(" ")], { type: "text/plain" })
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement("a")
                  a.href = url
                  a.download = "transcript.txt"
                  a.click()
                  URL.revokeObjectURL(url)
                }}
              >
                <Download className="size-3" />
                Export
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="max-h-64 overflow-y-auto rounded border border-border/50 bg-muted/20 p-3 text-sm leading-relaxed">
              {liveTranscript.join(" ")}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
