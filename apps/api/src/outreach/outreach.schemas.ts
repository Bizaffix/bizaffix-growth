import { z } from 'zod';
import { CHANNELS, ENROLLMENT_STATUSES, LEAD_STAGES, MESSAGE_STATUSES, SEQUENCE_STATUSES } from '@bizaffix/shared';

const text = (max: number) => z.string().max(max).nullable().optional().transform((v) => (v?.trim() ? v : null));

export const VariantSchema = z.object({
  id: z.string().optional(),
  label: z.string().trim().min(1).max(10),
  subject: text(300),
  body: text(10_000),
  aiInstructions: text(2000),
  waTemplateName: text(200),
  waLanguage: text(20),
  waParams: z.array(z.string().max(200)).max(20).nullable().optional(),
  weight: z.number().int().min(0).max(100).default(1),
});

export const StepSchema = z.object({
  id: z.string().optional(),
  channel: z.enum(CHANNELS).default('EMAIL'),
  delayDays: z.number().int().min(0).max(90).default(3),
  variants: z.array(VariantSchema).min(1).max(5),
});

export const SequenceSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: text(2000),
  stopOnReply: z.boolean().default(true),
  steps: z.array(StepSchema).min(1).max(10),
});
export type SequenceInput = z.infer<typeof SequenceSchema>;

export const SequenceStatusSchema = z.object({ status: z.enum(SEQUENCE_STATUSES) });

export const EnrollSchema = z
  .object({
    leadIds: z.array(z.string()).max(500).optional(),
    /** Enroll every lead matching a filter (e.g. all Qualified leads with score >= 60). */
    filter: z
      .object({
        stage: z.enum(LEAD_STAGES).optional(),
        minScore: z.number().int().min(0).max(100).optional(),
      })
      .optional(),
    /** Only with a single lead: send to this contact instead of the best one found. */
    contactId: z.string().optional(),
  })
  .refine((v) => v.leadIds?.length || v.filter, { message: 'Give leadIds or a filter' });
export type EnrollInput = z.infer<typeof EnrollSchema>;

export const ListMessagesSchema = z.object({
  status: z.enum(MESSAGE_STATUSES).optional(),
  direction: z.enum(['OUTBOUND', 'INBOUND']).optional(),
  leadId: z.string().optional(),
  sequenceId: z.string().optional(),
  take: z.coerce.number().int().min(1).max(200).default(100),
});

export const ListEnrollmentsSchema = z.object({
  sequenceId: z.string().optional(),
  leadId: z.string().optional(),
  status: z.enum(ENROLLMENT_STATUSES).optional(),
});

export const EditMessageSchema = z.object({
  subject: z.string().trim().max(300).optional(),
  body: z.string().trim().min(1).max(20_000).optional(),
});

export const ContactPrefsSchema = z.object({
  whatsappOptIn: z.boolean().optional(),
  doNotContact: z.boolean().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.email().nullable().optional(),
});

export const TestEmailSchema = z.object({ to: z.email() });
