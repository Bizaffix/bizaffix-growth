-- CreateTable
CREATE TABLE "NpiProvider" (
    "npi" TEXT NOT NULL,
    "entityType" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "organizationName" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "credential" TEXT,
    "taxonomyCode" TEXT,
    "taxonomyLabel" TEXT,
    "taxonomyGroup" TEXT,
    "taxonomies" JSONB,
    "address1" TEXT,
    "address2" TEXT,
    "city" TEXT,
    "state" TEXT,
    "postalCode" TEXT,
    "phone" TEXT,
    "fax" TEXT,
    "otherLocations" JSONB,
    "officialName" TEXT,
    "officialTitle" TEXT,
    "officialPhone" TEXT,
    "enumeratedAt" DATE NOT NULL,
    "lastUpdatedAt" DATE,
    "deactivatedAt" DATE,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "geocodeStatus" TEXT,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NpiProvider_pkey" PRIMARY KEY ("npi")
);

-- CreateTable
CREATE TABLE "NpiFeedRun" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "rowsRead" INTEGER NOT NULL DEFAULT 0,
    "newProviders" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "NpiFeedRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NpiProvider_enumeratedAt_idx" ON "NpiProvider"("enumeratedAt");

-- CreateIndex
CREATE INDEX "NpiProvider_state_enumeratedAt_idx" ON "NpiProvider"("state", "enumeratedAt");

-- CreateIndex
CREATE INDEX "NpiProvider_taxonomyCode_enumeratedAt_idx" ON "NpiProvider"("taxonomyCode", "enumeratedAt");

-- CreateIndex
CREATE INDEX "NpiProvider_geocodeStatus_idx" ON "NpiProvider"("geocodeStatus");

-- CreateIndex
CREATE UNIQUE INDEX "NpiFeedRun_fileName_key" ON "NpiFeedRun"("fileName");

-- CreateIndex
CREATE INDEX "Company_organizationId_sourceRef_idx" ON "Company"("organizationId", "sourceRef");

