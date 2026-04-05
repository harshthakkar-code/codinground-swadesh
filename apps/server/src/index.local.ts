import { createDb } from "@my-better-t-app/db";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";

import { LocalBucket } from "./local-bucket";
import recordings from "./routes/recordings";

const app = new Hono();

app.use(logger());
app.use("/*", async (c, next) => {
  const handler = cors({
    origin: process.env.CORS_ORIGIN ?? "http://localhost:3001",
    allowMethods: ["GET", "POST", "PATCH", "OPTIONS"],
  });
  return handler(c, next);
});

app.use("/*", async (c, next) => {
  const db = createDb(process.env.DATABASE_URL!);
  c.set("db" as never, db);
  await next();
});

app.get("/", (c) => c.text("OK"));
app.route("/api/recordings", recordings);

const localBucket = new LocalBucket();

const PORT = Number(process.env.PORT ?? 8787);

export default {
  port: PORT,
  fetch(req: Request) {
    return app.fetch(req, {
      DATABASE_URL: process.env.DATABASE_URL,
      CORS_ORIGIN: process.env.CORS_ORIGIN ?? "http://localhost:3001",
      TRANSCRIPTION_SERVICE_URL:
        process.env.TRANSCRIPTION_SERVICE_URL ?? "http://localhost:8000",
      AUDIO_BUCKET: localBucket,
    } as never);
  },
};

console.log(`Local server running on http://localhost:${PORT}`);
