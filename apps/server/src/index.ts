import { createDb } from "@my-better-t-app/db";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";

import recordings from "./routes/recordings";
import type { Env } from "./types";

const app = new Hono<{ Bindings: Env }>();

app.use(logger());
app.use("/*", async (c, next) => {
  const handler = cors({
    origin: c.env.CORS_ORIGIN,
    allowMethods: ["GET", "POST", "PATCH", "OPTIONS"],
  });
  return handler(c, next);
});

app.use("/*", async (c, next) => {
  const db = createDb(c.env.DATABASE_URL);
  c.set("db" as never, db);
  await next();
});

app.get("/", (c) => {
  return c.text("OK");
});

app.route("/api/recordings", recordings);

export default app;
