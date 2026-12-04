CREATE TABLE "RoomChatMessage" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "senderId" TEXT,
    "sourceText" TEXT NOT NULL,
    "sourceLanguage" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoomChatMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RoomChatTranslation" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "targetLanguage" TEXT NOT NULL,
    "translatedText" TEXT NOT NULL,

    CONSTRAINT "RoomChatTranslation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RoomChatMessage_roomId_createdAt_idx" ON "RoomChatMessage"("roomId", "createdAt");
CREATE UNIQUE INDEX "RoomChatTranslation_messageId_recipientId_key"
    ON "RoomChatTranslation"("messageId", "recipientId");

ALTER TABLE "RoomChatMessage"
    ADD CONSTRAINT "RoomChatMessage_roomId_fkey"
    FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RoomChatMessage"
    ADD CONSTRAINT "RoomChatMessage_senderId_fkey"
    FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RoomChatTranslation"
    ADD CONSTRAINT "RoomChatTranslation_messageId_fkey"
    FOREIGN KEY ("messageId") REFERENCES "RoomChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RoomChatTranslation"
    ADD CONSTRAINT "RoomChatTranslation_recipientId_fkey"
    FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
