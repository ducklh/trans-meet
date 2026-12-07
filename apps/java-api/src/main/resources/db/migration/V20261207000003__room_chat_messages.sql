CREATE TABLE IF NOT EXISTS "RoomChatMessage" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "senderId" TEXT,
    "sourceText" TEXT NOT NULL,
    "sourceLanguage" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RoomChatMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "RoomChatTranslation" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "targetLanguage" TEXT NOT NULL,
    "translatedText" TEXT NOT NULL,
    CONSTRAINT "RoomChatTranslation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RoomChatMessage_roomId_createdAt_idx"
    ON "RoomChatMessage"("roomId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "RoomChatTranslation_messageId_recipientId_key"
    ON "RoomChatTranslation"("messageId", "recipientId");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RoomChatMessage_roomId_fkey') THEN
        ALTER TABLE "RoomChatMessage" ADD CONSTRAINT "RoomChatMessage_roomId_fkey"
            FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RoomChatMessage_senderId_fkey') THEN
        ALTER TABLE "RoomChatMessage" ADD CONSTRAINT "RoomChatMessage_senderId_fkey"
            FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RoomChatTranslation_messageId_fkey') THEN
        ALTER TABLE "RoomChatTranslation" ADD CONSTRAINT "RoomChatTranslation_messageId_fkey"
            FOREIGN KEY ("messageId") REFERENCES "RoomChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RoomChatTranslation_recipientId_fkey') THEN
        ALTER TABLE "RoomChatTranslation" ADD CONSTRAINT "RoomChatTranslation_recipientId_fkey"
            FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
