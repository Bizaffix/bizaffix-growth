import { z } from 'zod';
import { LEAD_PRIORITIES, LEAD_SOURCE_KEYS, LEAD_STAGES } from '@bizaffix/shared';

const optionalText = z.string().trim().max(500).optional().or(z.literal('').transform(() => undefined));

export const CreateLeadSchema = z.object({
  company: z.object({
    name: z.string().trim().min(1).max(200),
    website: optionalText,
    industry: optionalText,
    country: optionalText,
    city: optionalText,
    phone: optionalText,
    size: optionalText,
    description: z.string().max(5000).optional(),
  }),
  contact: z
    .object({
      name: z.string().trim().min(1).max(200),
      title: optionalText,
      email: z.email().optional().or(z.literal('').transform(() => undefined)),
      phone: optionalText,
      linkedinUrl: optionalText,
    })
    .optional(),
  priority: z.enum(LEAD_PRIORITIES).default('MEDIUM'),
  dealValue: z.number().nonnegative().optional(),
  interestedService: optionalText,
  notes: z.string().max(10000).optional(),
  source: z.string().max(50).default('manual'),
});
export type CreateLeadInput = z.infer<typeof CreateLeadSchema>;

export const UpdateLeadSchema = z.object({
  stage: z.enum(LEAD_STAGES).optional(),
  priority: z.enum(LEAD_PRIORITIES).optional(),
  score: z.number().int().min(0).max(100).nullable().optional(),
  dealValue: z.number().nonnegative().nullable().optional(),
  interestedService: z.string().max(200).nullable().optional(),
  notes: z.string().max(10000).nullable().optional(),
  ownerId: z.string().nullable().optional(),
});
export type UpdateLeadInput = z.infer<typeof UpdateLeadSchema>;

export const ListLeadsSchema = z.object({
  stage: z.enum(LEAD_STAGES).optional(),
  priority: z.enum(LEAD_PRIORITIES).optional(),
  /** A source group from LEAD_SOURCE_GROUPS, e.g. compass. */
  source: z.enum(LEAD_SOURCE_KEYS).optional(),
  q: z.string().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListLeadsInput = z.infer<typeof ListLeadsSchema>;

export const NoteSchema = z.object({ content: z.string().trim().min(1).max(10000) });
