-- Website alerts on WhatsApp.
ALTER TABLE "Organization" ADD COLUMN     "whatsappAlertLanguage" TEXT NOT NULL DEFAULT 'en',
ADD COLUMN     "whatsappAlertNumbers" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "whatsappAlertTemplate" TEXT;

-- Check websites every minute by default, including those still on the old 5-minute default.
ALTER TABLE "MonitoredSite" ALTER COLUMN "uptimeIntervalMin" SET DEFAULT 1;
UPDATE "MonitoredSite" SET "uptimeIntervalMin" = 1 WHERE "uptimeIntervalMin" = 5;
