"use client"

import Link from "next/link"
import { useParams } from "next/navigation"
import { useEffect, useState } from "react"
import { ArrowLeft, Clock, Download, Users } from "lucide-react"

import { Button } from "@my-better-t-app/ui/components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@my-better-t-app/ui/components/card"
import { env } from "@my-better-t-app/env/web"

interface TranscriptSegment {
  speaker: string | null
  start: number
  end: number
  text: string
}

interface TranscriptData {
  recordingId: string
  status: string
  speakerCount: number | null
  isFinal: boolean
  segments: TranscriptSegment[]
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

function downloadTranscript(segments: TranscriptSegment[]): void {
  const lines = segments.map((s) => {
    const speaker = s.speaker ?? "Speaker"
    return `${speaker} [${formatTimestamp(s.start)} - ${formatTimestamp(s.end)}]: ${s.text}`
  })
  const blob = new Blob([lines.join("\n")], { type: "text/plain" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = "transcript.txt"
  a.click()
  URL.revokeObjectURL(url)
}

function statusLabel(status: string): string {
  switch (status) {
    case "recording": return "Recording in progress"
    case "uploading": return "Uploading chunks"
    case "transcribing": return "Transcribing & identifying speakers..."
    case "completed": return "Completed"
    case "failed": return "Failed"
    default: return status
  }
}

export default function RecordingDetailPage() {
  const params = useParams<{ id: string }>()
  const [data, setData] = useState<TranscriptData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!params.id) return

    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const fetchTranscript = () => {
      fetch(`${env.NEXT_PUBLIC_SERVER_URL}/api/recordings/${params.id}/transcript`)
        .then((r) => {
          if (!r.ok) throw new Error("Recording not found")
          return r.json()
        })
        .then((d: TranscriptData) => {
          if (cancelled) return
          setData(d)
          setLoading(false)
          if (d.status === "transcribing" || d.status === "recording" || d.status === "uploading") {
            timer = setTimeout(fetchTranscript, 3000)
          }
        })
        .catch((e: Error) => {
          if (cancelled) return
          setError(e.message)
          setLoading(false)
        })
    }

    fetchTranscript()

    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [params.id])

  if (loading) {
    return (
      <div className="container mx-auto max-w-2xl px-4 py-6">
        <p className="py-12 text-center text-sm text-muted-foreground">Loading transcript...</p>
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="container mx-auto flex max-w-2xl flex-col gap-4 px-4 py-6">
        <Link href="/" className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          Back to recordings
        </Link>
        <Card>
          <CardContent className="py-8">
            <p className="text-center text-sm text-red-500">{error ?? "Failed to load recording"}</p>
          </CardContent>
        </Card>
      </div>
    )
  }

  const totalDuration = data.segments.length > 0
    ? Math.max(...data.segments.map((s) => s.end))
    : 0

  return (
    <div className="container mx-auto flex max-w-2xl flex-col gap-4 px-4 py-6">
      <Link href="/" className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        Back to recordings
      </Link>

      {/* Header */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg">Transcript</CardTitle>
              <CardDescription>{statusLabel(data.status)}</CardDescription>
            </div>
            {data.segments.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => downloadTranscript(data.segments)}
              >
                <Download className="size-3" />
                Export
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <Clock className="size-3" />
              {formatTimestamp(totalDuration)}
            </span>
            {data.speakerCount !== null && data.speakerCount > 0 && (
              <span className="flex items-center gap-1">
                <Users className="size-3" />
                {data.speakerCount} speaker{data.speakerCount !== 1 ? "s" : ""}
              </span>
            )}
            <span>{data.segments.length} segments</span>
            {data.isFinal && (
              <span className="rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-medium text-green-700 dark:bg-green-900/30 dark:text-green-400">
                Final
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Transcript */}
      {data.segments.length === 0 ? (
        <Card>
          <CardContent className="py-8">
            <p className="text-center text-sm text-muted-foreground">
              {data.status === "transcribing"
                ? "Transcription in progress..."
                : "No transcript available"}
            </p>
          </CardContent>
        </Card>
      ) : data.isFinal ? (
        <Card>
          <CardContent className="flex flex-col gap-2 pt-4">
            {data.segments.map((seg, i) => (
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
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Preview Transcript</CardTitle>
            <CardDescription>Speaker labels will be added after processing completes</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="rounded border border-border/50 bg-muted/20 p-3 text-sm leading-relaxed">
              {data.segments.map((seg) => seg.text).join(" ")}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
