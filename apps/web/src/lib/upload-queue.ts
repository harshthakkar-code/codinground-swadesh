export type ChunkUploadStatus = "pending" | "uploading" | "acked" | "failed"

export interface ChunkEntry {
  chunkIndex: number
  blob: Blob
  duration: number
  status: ChunkUploadStatus
  retries: number
  ackId?: string
  transcription?: string
}

export type QueueListener = (entries: ChunkEntry[]) => void
export type TranscriptionListener = (chunkIndex: number, text: string) => void

const MAX_RETRIES = 5
const MAX_CONCURRENCY = 2
const BASE_DELAY_MS = 1000

export class UploadQueue {
  private entries: ChunkEntry[] = []
  private listeners: QueueListener[] = []
  private transcriptionListeners: TranscriptionListener[] = []
  private activeUploads = 0
  private serverUrl: string
  private recordingId: string
  private aborted = false

  constructor(serverUrl: string, recordingId: string) {
    this.serverUrl = serverUrl
    this.recordingId = recordingId
  }

  enqueue(chunkIndex: number, blob: Blob, duration: number): void {
    const existing = this.entries.find((e) => e.chunkIndex === chunkIndex)
    if (existing) return

    this.entries.push({
      chunkIndex,
      blob,
      duration,
      status: "pending",
      retries: 0,
    })
    this.notify()
    this.processNext()
  }

  onUpdate(listener: QueueListener): () => void {
    this.listeners.push(listener)
    return () => {
      const idx = this.listeners.indexOf(listener)
      if (idx !== -1) this.listeners.splice(idx, 1)
    }
  }

  onTranscription(listener: TranscriptionListener): () => void {
    this.transcriptionListeners.push(listener)
    return () => {
      const idx = this.transcriptionListeners.indexOf(listener)
      if (idx !== -1) this.transcriptionListeners.splice(idx, 1)
    }
  }

  getEntries(): ChunkEntry[] {
    return [...this.entries]
  }

  getAckedCount(): number {
    return this.entries.filter((e) => e.status === "acked").length
  }

  getTotalCount(): number {
    return this.entries.length
  }

  abort(): void {
    this.aborted = true
  }

  private notify(): void {
    const snapshot = this.getEntries()
    for (const listener of this.listeners) {
      listener(snapshot)
    }
  }

  private async processNext(): Promise<void> {
    if (this.aborted) return
    if (this.activeUploads >= MAX_CONCURRENCY) return

    const pending = this.entries.find((e) => e.status === "pending")
    if (!pending) return

    pending.status = "uploading"
    this.activeUploads++
    this.notify()

    try {
      const formData = new FormData()
      formData.append("file", pending.blob, `chunk-${pending.chunkIndex}.wav`)
      formData.append("chunkIndex", String(pending.chunkIndex))
      formData.append("duration", String(pending.duration))

      const resp = await fetch(
        `${this.serverUrl}/api/recordings/${this.recordingId}/chunks`,
        { method: "POST", body: formData },
      )

      if (!resp.ok) throw new Error(`Upload failed: ${resp.status}`)

      const result = (await resp.json()) as { ackId: string; transcription?: string }
      pending.status = "acked"
      pending.ackId = result.ackId
      pending.transcription = result.transcription

      if (result.transcription) {
        for (const listener of this.transcriptionListeners) {
          listener(pending.chunkIndex, result.transcription)
        }
      }
    } catch {
      pending.retries++
      if (pending.retries >= MAX_RETRIES) {
        pending.status = "failed"
      } else {
        pending.status = "pending"
        const delay = BASE_DELAY_MS * 2 ** (pending.retries - 1)
        await new Promise((r) => setTimeout(r, delay))
      }
    } finally {
      this.activeUploads--
      this.notify()
      this.processNext()
    }

    // Kick off another if available
    this.processNext()
  }

  async reconcile(): Promise<void> {
    try {
      const resp = await fetch(
        `${this.serverUrl}/api/recordings/${this.recordingId}/status`,
      )
      if (!resp.ok) return

      const data = (await resp.json()) as { ackedChunkIndices: number[] }
      const ackedSet = new Set(data.ackedChunkIndices)

      for (const entry of this.entries) {
        if (ackedSet.has(entry.chunkIndex)) {
          entry.status = "acked"
        } else if (entry.status === "acked") {
          // Server doesn't have it, re-upload
          entry.status = "pending"
          entry.retries = 0
        }
      }

      this.notify()
      this.processNext()
    } catch {
      // Reconciliation failed, will retry later
    }
  }

  retryFailed(): void {
    for (const entry of this.entries) {
      if (entry.status === "failed") {
        entry.status = "pending"
        entry.retries = 0
      }
    }
    this.notify()
    this.processNext()
  }
}
