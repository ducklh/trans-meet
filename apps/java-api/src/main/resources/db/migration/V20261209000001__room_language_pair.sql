ALTER TABLE "Room"
    ADD COLUMN "sourceLanguage" TEXT NOT NULL DEFAULT 'vi',
    ADD COLUMN "targetLanguage" TEXT NOT NULL DEFAULT 'ja';

UPDATE "RoomMember" AS room_member
SET "sourceLanguage" = CASE WHEN room_member."role" = 'host' THEN room."sourceLanguage" ELSE room."targetLanguage" END,
    "targetLanguage" = CASE WHEN room_member."role" = 'host' THEN room."targetLanguage" ELSE room."sourceLanguage" END,
    "languagePreferencesSet" = true
FROM "Room" AS room
WHERE room_member."roomId" = room."id";
