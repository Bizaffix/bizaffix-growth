-- The source and time of a lead's latest enquiry (website form, Compass), for the CRM's Source column and filter.
ALTER TABLE "Lead" ADD COLUMN "lastInboundSource" TEXT,
ADD COLUMN "lastInboundAt" TIMESTAMP(3);

-- Enquiries that joined an existing lead before these columns existed were saved as system notes.
UPDATE "Lead" AS l
SET "lastInboundSource" = a."actorId", "lastInboundAt" = a."createdAt"
FROM (
  SELECT DISTINCT ON ("leadId") "leadId", "actorId", "createdAt"
  FROM "Activity"
  WHERE "type" = 'NOTE' AND "actorType" = 'SYSTEM' AND "actorId" IN ('website', 'compass') AND "leadId" IS NOT NULL
  ORDER BY "leadId", "createdAt" DESC
) AS a
WHERE l."id" = a."leadId";
