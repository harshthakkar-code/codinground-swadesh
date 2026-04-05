export interface Env {
  DATABASE_URL: string;
  CORS_ORIGIN: string;
  TRANSCRIPTION_SERVICE_URL: string;
  AUDIO_BUCKET: R2Bucket;
}
