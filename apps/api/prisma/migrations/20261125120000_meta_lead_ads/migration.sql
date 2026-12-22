-- CreateTable
CREATE TABLE "MetaLead" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "leadgenId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "formId" TEXT,
    "adId" TEXT,
    "platform" TEXT NOT NULL DEFAULT 'facebook',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "leadId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetaLead_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MetaLead_leadgenId_key" ON "MetaLead"("leadgenId");

-- CreateIndex
CREATE INDEX "MetaLead_organizationId_createdAt_idx" ON "MetaLead"("organizationId", "createdAt");

-- AddForeignKey
ALTER TABLE "MetaLead" ADD CONSTRAINT "MetaLead_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaLead" ADD CONSTRAINT "MetaLead_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;
