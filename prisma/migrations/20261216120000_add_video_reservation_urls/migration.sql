ALTER TABLE "VideoReservation"
ADD COLUMN "videoUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

UPDATE "VideoReservation"
SET "videoUrls" = ARRAY["videoUrl"]
WHERE "videoUrl" IS NOT NULL AND "videoUrl" <> '';