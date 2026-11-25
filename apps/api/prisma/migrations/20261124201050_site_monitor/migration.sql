-- AlterTable
ALTER TABLE "WebsiteAudit" ADD COLUMN     "comparison" JSONB,
ADD COLUMN     "monitoredSiteId" TEXT;

-- CreateTable
CREATE TABLE "MonitoredSite" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "runHour" INTEGER NOT NULL DEFAULT 7,
    "nextRunAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MonitoredSite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MonitoredSite_enabled_nextRunAt_idx" ON "MonitoredSite"("enabled", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "MonitoredSite_organizationId_url_key" ON "MonitoredSite"("organizationId", "url");

-- CreateIndex
CREATE INDEX "WebsiteAudit_monitoredSiteId_createdAt_idx" ON "WebsiteAudit"("monitoredSiteId", "createdAt");

-- AddForeignKey
ALTER TABLE "WebsiteAudit" ADD CONSTRAINT "WebsiteAudit_monitoredSiteId_fkey" FOREIGN KEY ("monitoredSiteId") REFERENCES "MonitoredSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitoredSite" ADD CONSTRAINT "MonitoredSite_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
