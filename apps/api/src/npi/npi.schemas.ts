import { z } from 'zod';
import { US_STATE_CODES } from '@bizaffix/shared';

const text = (max: number) => z.string().trim().max(max).optional().or(z.literal('').transform(() => undefined));

/** Filters shared by the list, map and export endpoints (query string). */
export const ProviderFilterSchema = z.object({
  /** Only providers registered in the last N days. Empty = any date. */
  registeredWithinDays: z.coerce.number().int().min(1).max(3650).optional(),
  /** NUCC grouping, e.g. "Allopathic & Osteopathic Physicians". */
  group: text(120),
  /** NUCC classification, e.g. "Family Medicine", "Dentist". */
  specialty: text(120),
  entityType: z.enum(['1', '2']).optional().transform((v) => (v ? (Number(v) as 1 | 2) : undefined)),
  state: z.enum(US_STATE_CODES).optional(),
  city: text(80),
  /** Name or NPI number. */
  q: text(120),
  /** Only providers not yet in this organization's CRM. */
  notInCrm: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
});
export type ProviderFilter = z.infer<typeof ProviderFilterSchema>;

export const ListProvidersSchema = ProviderFilterSchema.extend({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const ExportSchema = ProviderFilterSchema.extend({
  /** Comma-separated NPIs to export instead of everything matching the filters. */
  npis: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v.split(',').map((s) => s.trim()).filter(Boolean)))
    .pipe(z.array(z.string().regex(/^\d{10}$/, 'NPIs are 10 digits')).min(1).max(5000).optional()),
});

export const RegistrySearchSchema = z.object({
  specialty: text(120),
  state: z.enum(US_STATE_CODES).optional(),
  city: text(80),
  postalCode: z.string().trim().regex(/^\d{2,5}$/, 'Use 2 to 5 digits of a ZIP code').optional().or(z.literal('').transform(() => undefined)),
  entityType: z.union([z.literal(1), z.literal(2)]).optional(),
  name: z.string().trim().min(2).max(120).optional().or(z.literal('').transform(() => undefined)),
});

export const ImportProvidersSchema = z.object({ npis: z.array(z.string().regex(/^\d{10}$/)).min(1).max(100) });

export const ExportSelectedSchema = z.object({ npis: z.array(z.string().regex(/^\d{10}$/)).min(1).max(10_000) });
