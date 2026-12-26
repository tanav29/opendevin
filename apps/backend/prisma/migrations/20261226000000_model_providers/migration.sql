ALTER TABLE "User" ADD COLUMN "defaultProviderId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ProjectSession" ADD COLUMN "providerId" TEXT NOT NULL DEFAULT '';

CREATE TABLE "ModelProvider" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "baseUrl" TEXT,
    "credential" TEXT,
    "refreshToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "refreshAfter" TIMESTAMP(3),
    "oauthClientId" TEXT,
    "oauthSubject" TEXT,
    "oauthEmail" TEXT,

    CONSTRAINT "ModelProvider_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ModelProvider_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ModelProvider_userId_idx" ON "ModelProvider"("userId");
