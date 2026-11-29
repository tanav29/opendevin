/*
  Warnings:

  - You are about to drop the column `checkpointError` on the `ProjectSession` table. All the data in the column will be lost.
  - You are about to drop the column `sandboxExpiresAt` on the `ProjectSession` table. All the data in the column will be lost.
  - You are about to drop the `WorkspaceCheckpoint` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "WorkspaceCheckpoint" DROP CONSTRAINT "WorkspaceCheckpoint_sessionId_fkey";

-- AlterTable
ALTER TABLE "ProjectSession" DROP COLUMN "checkpointError",
DROP COLUMN "sandboxExpiresAt";

-- DropTable
DROP TABLE "WorkspaceCheckpoint";
