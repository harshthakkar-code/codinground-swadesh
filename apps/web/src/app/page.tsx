"use client"

import Link from "next/link"
import { useCallback, useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Mic, Clock, Users, ChevronRight, Upload } from "lucide-react"

import { Button } from "@my-better-t-app/ui/components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@my-better-t-app/ui/components/card"
import { env } from "@my-better-t-app/env/web"

interface Recording {
  id: string
  startedAt: string
  stoppedAt: string | null
  status: string
  totalChunks: number | null
  totalDuration: number | null
  speakerCount: number | null
  createdAt: string
}

function formatDuration(seconds: number | null): string {
  if (!seconds) return "--"
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

function formatDate(dateStr: string): string {
  const d = new Date(dateStr)
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function statusBadge(status: string): { label: string; className: string } {
  switch (status) {
    case "recording":
      return { label: "Recording", className: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400" }
    case "uploading":
      return { label: "Uploading", className: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400" }
    case "transcribing":
      return { label: "Transcribing", className: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400" }
    case "completed":
      return { label: "Completed", className: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" }
    case "failed":
      return { label: "Failed", className: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400" }
    default:
      return { label: status, className: "bg-muted text-muted-foreground" }
  }
}

const ACCEPTED_AUDIO = ".wav,.mp3,.flac,.ogg,.m4a,.webm"

export default function Home() {
  const router = useRouter()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [recordings, setRecordings] = useState<Recording[]>([])
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)

  useEffect(() => {
    fetch(`${env.NEXT_PUBLIC_SERVER_URL}/api/recordings`)
      .then((r) => r.json())
      .then((data: { recordings: Recording[] }) => {
        setRecordings(data.recordings)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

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

  return (
    <div className="container mx-auto flex max-w-2xl flex-col gap-4 px-4 py-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Recordings</h1>
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED_AUDIO}
            className="hidden"
            onChange={handleFileUpload}
          />
          <Button
            variant="outline"
            className="gap-2"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="size-4" />
            {uploading ? "Uploading..." : "Upload Audio"}
          </Button>
          <Link href="/recorder">
            <Button className="gap-2">
              <Mic className="size-4" />
              New Recording
            </Button>
          </Link>
        </div>
      </div>

      {loading && (
        <p className="py-8 text-center text-sm text-muted-foreground">Loading...</p>
      )}

      {!loading && recordings.length === 0 && (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12">
            <Mic className="size-10 text-muted-foreground/50" />
            <p className="text-sm text-muted-foreground">No recordings yet</p>
            <Link href="/recorder">
              <Button variant="outline" size="sm" className="gap-2">
                <Mic className="size-3" />
                Start your first recording
              </Button>
            </Link>
          </CardContent>
        </Card>
      )}

      {!loading && recordings.length > 0 && (
        <div className="flex flex-col gap-2">
          {recordings.map((rec) => {
            const badge = statusBadge(rec.status)
            return (
              <Link key={rec.id} href={`/recordings/${rec.id}` as never}>
                <Card className="transition-colors hover:bg-muted/50">
                  <CardContent className="flex items-center gap-4 py-3">
                    <div className="flex flex-1 flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium">
                          {formatDate(rec.createdAt)}
                        </span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${badge.className}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <Clock className="size-3" />
                          {formatDuration(rec.totalDuration)}
                        </span>
                        {rec.totalChunks !== null && (
                          <span>{rec.totalChunks} chunks</span>
                        )}
                        {rec.speakerCount !== null && rec.speakerCount > 0 && (
                          <span className="flex items-center gap-1">
                            <Users className="size-3" />
                            {rec.speakerCount} speaker{rec.speakerCount !== 1 ? "s" : ""}
                          </span>
                        )}
                      </div>
                    </div>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </CardContent>
                </Card>
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}
