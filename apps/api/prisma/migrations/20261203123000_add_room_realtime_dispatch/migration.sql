ALTER TABLE "Room"
ADD COLUMN "realtimeEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "realtimeDispatchId" TEXT;
