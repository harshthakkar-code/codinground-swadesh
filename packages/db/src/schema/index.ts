import {
  boolean,
  doublePrecision,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const recordingStatusEnum = pgEnum("recording_status", [
  "recording",
  "uploading",
  "transcribing",
  "completed",
  "failed",
]);

export const recordings = pgTable("recordings", {
  id: uuid("id").defaultRandom().primaryKey(),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  stoppedAt: timestamp("stopped_at"),
  status: recordingStatusEnum("status").default("recording").notNull(),
  totalChunks: integer("total_chunks"),
  totalDuration: doublePrecision("total_duration"),
  speakerCount: integer("speaker_count"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const chunks = pgTable("chunks", {
  id: uuid("id").defaultRandom().primaryKey(),
  recordingId: uuid("recording_id")
    .references(() => recordings.id, { onDelete: "cascade" })
    .notNull(),
  chunkIndex: integer("chunk_index").notNull(),
  fileName: text("file_name").notNull(),
  fileSize: integer("file_size").notNull(),
  duration: doublePrecision("duration").notNull(),
  bucketPath: text("bucket_path").notNull(),
  ackedAt: timestamp("acked_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const transcriptions = pgTable("transcriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  recordingId: uuid("recording_id")
    .references(() => recordings.id, { onDelete: "cascade" })
    .notNull(),
  chunkIndex: integer("chunk_index"),
  speakerLabel: text("speaker_label"),
  startTime: doublePrecision("start_time").notNull(),
  endTime: doublePrecision("end_time").notNull(),
  text: text("text").notNull(),
  confidence: doublePrecision("confidence"),
  isFinal: boolean("is_final").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});
