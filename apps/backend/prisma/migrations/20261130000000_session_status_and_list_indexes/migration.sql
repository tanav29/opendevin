BEGIN;

ALTER TABLE "ProjectSession"
  ADD COLUMN "hasAssistant" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "messageVersion" INTEGER NOT NULL DEFAULT 0;

UPDATE "ProjectSession"
SET "hasAssistant" = "messageList" @> '[{"role":"assistant"}]'::jsonb,
    "messageVersion" = jsonb_array_length("messageList")
WHERE "messageList" <> '[]'::jsonb;

CREATE INDEX "Project_userId_idx" ON "Project"("userId");
CREATE INDEX "ProjectSession_projectId_archivedAt_updatedAt_id_idx"
  ON "ProjectSession"("projectId", "archivedAt", "updatedAt", "id");
CREATE INDEX "ProjectSession_archivedAt_updatedAt_id_idx"
  ON "ProjectSession"("archivedAt", "updatedAt", "id");

COMMIT;
