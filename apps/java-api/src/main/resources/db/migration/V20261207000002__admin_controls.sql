ALTER TABLE "User"
    ADD COLUMN IF NOT EXISTS "role" TEXT NOT NULL DEFAULT 'USER',
    ADD COLUMN IF NOT EXISTS "locked" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "User" ADD CONSTRAINT "User_role_check" CHECK ("role" IN ('USER', 'ADMIN'));

CREATE TABLE "IpPolicy" (
    "id" TEXT NOT NULL,
    "policyType" TEXT NOT NULL,
    "cidr" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    CONSTRAINT "IpPolicy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "IpPolicy_policyType_check" CHECK ("policyType" IN ('ALLOW', 'BLOCK'))
);

CREATE TABLE "SensitiveTerm" (
    "id" TEXT NOT NULL,
    "term" TEXT NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SensitiveTerm_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SensitiveTerm_term_lower_key" ON "SensitiveTerm"(lower("term"));
CREATE INDEX "IpPolicy_expiresAt_idx" ON "IpPolicy"("expiresAt");
CREATE INDEX "SensitiveTerm_createdAt_idx" ON "SensitiveTerm"("createdAt");
CREATE INDEX "User_role_locked_idx" ON "User"("role", "locked");

ALTER TABLE "IpPolicy" ADD CONSTRAINT "IpPolicy_createdBy_fkey"
    FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SensitiveTerm" ADD CONSTRAINT "SensitiveTerm_createdBy_fkey"
    FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
