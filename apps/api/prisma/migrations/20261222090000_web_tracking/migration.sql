-- CreateTable
CREATE TABLE "WebSession" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "visitorId" TEXT,
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "landingPath" TEXT NOT NULL,
    "exitPath" TEXT NOT NULL,
    "referrerHost" TEXT,
    "source" TEXT NOT NULL DEFAULT 'direct',
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "utmTerm" TEXT,
    "utmContent" TEXT,
    "country" TEXT,
    "city" TEXT,
    "device" TEXT NOT NULL DEFAULT 'desktop',
    "browser" TEXT,
    "os" TEXT,
    "isReturning" BOOLEAN NOT NULL DEFAULT false,
    "pageviewCount" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "WebSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT,
    "path" TEXT NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,
    "data" JSONB,

    CONSTRAINT "WebEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WebSession_organizationId_startedAt_idx" ON "WebSession"("organizationId", "startedAt");

-- CreateIndex
CREATE INDEX "WebSession_organizationId_lastSeenAt_idx" ON "WebSession"("organizationId", "lastSeenAt");

-- CreateIndex
CREATE INDEX "WebSession_organizationId_clientId_lastSeenAt_idx" ON "WebSession"("organizationId", "clientId", "lastSeenAt");

-- CreateIndex
CREATE INDEX "WebSession_organizationId_visitorId_idx" ON "WebSession"("organizationId", "visitorId");

-- CreateIndex
CREATE INDEX "WebEvent_organizationId_type_ts_idx" ON "WebEvent"("organizationId", "type", "ts");

-- CreateIndex
CREATE INDEX "WebEvent_sessionId_ts_idx" ON "WebEvent"("sessionId", "ts");

-- AddForeignKey
ALTER TABLE "WebSession" ADD CONSTRAINT "WebSession_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebEvent" ADD CONSTRAINT "WebEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebEvent" ADD CONSTRAINT "WebEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "WebSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
