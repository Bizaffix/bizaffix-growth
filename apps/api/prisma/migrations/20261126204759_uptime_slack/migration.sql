-- AlterTable
ALTER TABLE "MonitoredSite" ADD COLUMN     "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "keyword" TEXT,
ADD COLUMN     "lastAlertAt" TIMESTAMP(3),
ADD COLUMN     "lastCheckAt" TIMESTAMP(3),
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "lastResponseMs" INTEGER,
ADD COLUMN     "lastStatusCode" INTEGER,
ADD COLUMN     "nextUptimeAt" TIMESTAMP(3),
ADD COLUMN     "sslExpiresAt" TIMESTAMP(3),
ADD COLUMN     "sslWarnedAt" TIMESTAMP(3),
ADD COLUMN     "uptimeEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "uptimeIntervalMin" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "uptimeStatus" TEXT NOT NULL DEFAULT 'UNKNOWN';

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "slackDailySummary" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "slackWebhookEncrypted" TEXT;

-- CreateTable
CREATE TABLE "UptimeCheck" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ok" BOOLEAN NOT NULL,
    "statusCode" INTEGER,
    "responseMs" INTEGER,
    "errorKind" TEXT,
    "error" TEXT,

    CONSTRAINT "UptimeCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UptimeIncident" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "errorKind" TEXT NOT NULL,
    "cause" TEXT NOT NULL,

    CONSTRAINT "UptimeIncident_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UptimeCheck_siteId_checkedAt_idx" ON "UptimeCheck"("siteId", "checkedAt");

-- CreateIndex
CREATE INDEX "UptimeIncident_siteId_startedAt_idx" ON "UptimeIncident"("siteId", "startedAt");

-- CreateIndex
CREATE INDEX "MonitoredSite_uptimeEnabled_nextUptimeAt_idx" ON "MonitoredSite"("uptimeEnabled", "nextUptimeAt");

-- AddForeignKey
ALTER TABLE "UptimeCheck" ADD CONSTRAINT "UptimeCheck_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "MonitoredSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UptimeIncident" ADD CONSTRAINT "UptimeIncident_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "MonitoredSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
