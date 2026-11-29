BEGIN;

LOCK TABLE "ProjectSession" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "ProjectSession"
        WHERE "workspacePath" NOT IN ('/home/user/workspace', '')
    ) THEN
        RAISE EXCEPTION 'Move sessions with custom workspace paths to /home/user/workspace before dropping workspacePath';
    END IF;
END;
$$;

ALTER TABLE "ProjectSession" DROP COLUMN "workspacePath";

COMMIT;
