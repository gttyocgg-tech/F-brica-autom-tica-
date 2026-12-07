-- ============================================================
-- db/migrations/004_videos_series.sql
-- Colunas de série/episódio/seed nos vídeos (+ aposentadoria de série, usada por retention.ts).
-- ============================================================
ALTER TABLE videos
  ADD COLUMN niche        text,
  ADD COLUMN series_id    uuid REFERENCES series(id),
  ADD COLUMN episode_no   int,
  ADD COLUMN card_video_id uuid,
  ADD COLUMN seed         bigint NOT NULL DEFAULT floor(random() * 9007199254740991)::bigint;

ALTER TABLE series ADD COLUMN retired_at timestamptz;
