const ROOT_DIR_NAME = "recordings"

async function getRoot(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(ROOT_DIR_NAME, { create: true })
}

async function getRecordingDir(
  recordingId: string,
  create = true,
): Promise<FileSystemDirectoryHandle> {
  const root = await getRoot()
  return root.getDirectoryHandle(recordingId, { create })
}

export async function writeChunk(
  recordingId: string,
  chunkIndex: number,
  blob: Blob,
): Promise<void> {
  const dir = await getRecordingDir(recordingId)
  const fileHandle = await dir.getFileHandle(`chunk-${chunkIndex}.wav`, {
    create: true,
  })
  const writable = await fileHandle.createWritable()
  await writable.write(blob)
  await writable.close()
}

export async function readChunk(
  recordingId: string,
  chunkIndex: number,
): Promise<Blob | null> {
  try {
    const dir = await getRecordingDir(recordingId, false)
    const fileHandle = await dir.getFileHandle(`chunk-${chunkIndex}.wav`)
    const file = await fileHandle.getFile()
    return file
  } catch {
    return null
  }
}

export async function listChunks(recordingId: string): Promise<number[]> {
  try {
    const dir = await getRecordingDir(recordingId, false)
    const indices: number[] = []
    const entries = dir as unknown as AsyncIterable<[string, FileSystemHandle]>

    for await (const [name] of entries) {
      const match = name.match(/^chunk-(\d+)\.wav$/)
      if (match?.[1]) {
        indices.push(Number.parseInt(match[1], 10))
      }
    }

    return indices.sort((a, b) => a - b)
  } catch {
    return []
  }
}

export async function removeChunk(
  recordingId: string,
  chunkIndex: number,
): Promise<void> {
  try {
    const dir = await getRecordingDir(recordingId, false)
    await dir.removeEntry(`chunk-${chunkIndex}.wav`)
  } catch {
    // Already removed or doesn't exist
  }
}

export async function clearRecording(recordingId: string): Promise<void> {
  try {
    const root = await getRoot()
    await root.removeEntry(recordingId, { recursive: true })
  } catch {
    // Already cleared
  }
}

export async function listRecordings(): Promise<string[]> {
  try {
    const root = await getRoot()
    const ids: string[] = []
    const entries = root as unknown as AsyncIterable<[string, FileSystemHandle]>
    for await (const [name, handle] of entries) {
      if (handle.kind === "directory") {
        ids.push(name)
      }
    }
    return ids
  } catch {
    return []
  }
}

export async function writeMetadata(
  recordingId: string,
  meta: { totalChunks?: number; totalDuration?: number },
): Promise<void> {
  const dir = await getRecordingDir(recordingId)
  const fileHandle = await dir.getFileHandle("meta.json", { create: true })
  const writable = await fileHandle.createWritable()
  await writable.write(JSON.stringify(meta))
  await writable.close()
}

export async function readMetadata(
  recordingId: string,
): Promise<{ totalChunks?: number; totalDuration?: number } | null> {
  try {
    const dir = await getRecordingDir(recordingId, false)
    const fileHandle = await dir.getFileHandle("meta.json")
    const file = await fileHandle.getFile()
    const text = await file.text()
    return JSON.parse(text)
  } catch {
    return null
  }
}
