-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "autopilotCheckedAt" TIMESTAMP(3),
ADD COLUMN     "autopilotRuleId" TEXT;

-- CreateTable
CREATE TABLE "AutopilotRule" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'openstreetmap',
    "query" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "onlyWithoutWebsite" BOOLEAN NOT NULL DEFAULT false,
    "maxNewLeads" INTEGER NOT NULL DEFAULT 10,
    "minScore" INTEGER NOT NULL DEFAULT 60,
    "sequenceId" TEXT,
    "runHour" INTEGER NOT NULL DEFAULT 9,
    "nextRunAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastResult" JSONB,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutopilotRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AutopilotRule_enabled_nextRunAt_idx" ON "AutopilotRule"("enabled", "nextRunAt");

-- CreateIndex
CREATE INDEX "Lead_autopilotRuleId_autopilotCheckedAt_idx" ON "Lead"("autopilotRuleId", "autopilotCheckedAt");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_autopilotRuleId_fkey" FOREIGN KEY ("autopilotRuleId") REFERENCES "AutopilotRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutopilotRule" ADD CONSTRAINT "AutopilotRule_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutopilotRule" ADD CONSTRAINT "AutopilotRule_sequenceId_fkey" FOREIGN KEY ("sequenceId") REFERENCES "Sequence"("id") ON DELETE SET NULL ON UPDATE CASCADE;
