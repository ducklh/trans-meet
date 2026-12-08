ALTER TABLE "RoomMember"
    ADD COLUMN "systemAudioConsent" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "RoomChatMessage"
    ADD COLUMN "audioSource" TEXT NOT NULL DEFAULT 'text';
