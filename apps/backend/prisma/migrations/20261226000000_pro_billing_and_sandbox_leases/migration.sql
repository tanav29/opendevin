ALTER TABLE "User" ADD COLUMN "dodoCustomerId" TEXT,
ADD COLUMN "dodoCheckoutUrl" TEXT,
ADD COLUMN "dodoCheckoutExpiresAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "User_dodoCustomerId_key" ON "User"("dodoCustomerId");

CREATE TABLE "BillingSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    CONSTRAINT "BillingSubscription_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "BillingSubscription_userId_status_idx" ON "BillingSubscription"("userId", "status");

CREATE TABLE "SandboxLease" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT,
    "sandboxId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SandboxLease_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SandboxLease_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SandboxLease_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ProjectSession"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "SandboxLease_sandboxId_key" ON "SandboxLease"("sandboxId");
CREATE INDEX "SandboxLease_userId_idx" ON "SandboxLease"("userId");
CREATE INDEX "SandboxLease_sessionId_idx" ON "SandboxLease"("sessionId");

-- E2B verifies which existing sandboxes are still alive on the first quota refresh.
INSERT INTO "SandboxLease" ("id", "userId", "sessionId", "sandboxId", "claimedAt", "expiresAt")
SELECT DISTINCT ON (s."sandboxId") 'existing-' || s."id", p."userId", s."id", s."sandboxId", s."createdAt", CURRENT_TIMESTAMP
FROM "ProjectSession" s JOIN "Project" p ON p."id" = s."projectId"
WHERE s."sandboxId" <> ''
ORDER BY s."sandboxId", s."archivedAt" NULLS FIRST, s."updatedAt" DESC;
