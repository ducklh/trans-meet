ALTER TABLE "User"
    ADD COLUMN "preferredLanguage" TEXT;

ALTER TABLE "RoomMember"
    ADD COLUMN "languagePreferencesSet" BOOLEAN NOT NULL DEFAULT false;

UPDATE "RoomMember"
SET "languagePreferencesSet" = true
WHERE "sourceLanguage" IS NOT NULL OR "targetLanguage" <> 'en';
