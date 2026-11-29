ALTER TABLE "ProjectSession"
ADD COLUMN "lastDiffFromReplacedSandbox" BOOLEAN NOT NULL DEFAULT false;

UPDATE "ProjectSession"
SET "lastDiffFromReplacedSandbox" = true, "diffBaseCommit" = NULL
WHERE "lastError" LIKE 'Fresh sandbox created; the previous workspace was not restored.%';
