ALTER TABLE "User"
    ADD COLUMN IF NOT EXISTS "preferredLanguage" TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'RoomMember'
          AND column_name = 'languagePreferencesSet'
    ) THEN
        ALTER TABLE "RoomMember"
            ADD COLUMN "languagePreferencesSet" BOOLEAN NOT NULL DEFAULT false;

        UPDATE "RoomMember"
        SET "languagePreferencesSet" = true
        WHERE "sourceLanguage" IS NOT NULL OR "targetLanguage" <> 'en';
    END IF;
END $$;
