BEGIN;

ALTER TABLE "ProjectSession" ADD COLUMN "messageList" JSONB NOT NULL DEFAULT '[]';

-- Keep message IDs and timestamps intact, including questionnaire IDs.
LOCK TABLE "Message" IN ACCESS EXCLUSIVE MODE;
UPDATE "ProjectSession" AS session
SET "messageList" = history.messages
FROM (
    SELECT "sessionId", jsonb_agg(
        to_jsonb(message) || jsonb_build_object(
            'createdAt', to_char("createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ) ORDER BY "createdAt", "id"
    ) AS messages
    FROM "Message" AS message
    GROUP BY "sessionId"
) AS history
WHERE session.id = history."sessionId";

DROP TABLE "Message";

COMMIT;
