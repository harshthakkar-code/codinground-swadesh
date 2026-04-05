import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const UPLOADS_DIR = join(import.meta.dir ?? process.cwd(), "..", "uploads");

export class LocalBucket {
  async put(key: string, data: ArrayBuffer | Uint8Array | string): Promise<void> {
    const filePath = join(UPLOADS_DIR, key);
    await mkdir(dirname(filePath), { recursive: true });
    const buffer = typeof data === "string" ? Buffer.from(data) : Buffer.from(data);
    await writeFile(filePath, buffer);
  }

  async get(key: string): Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null> {
    try {
      const filePath = join(UPLOADS_DIR, key);
      const buffer = await readFile(filePath);
      return {
        arrayBuffer: () => Promise.resolve(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)),
      };
    } catch {
      return null;
    }
  }
}
