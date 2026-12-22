import { TAXONOMY_ROWS } from './taxonomy.data';

export interface Taxonomy {
  code: string;
  group: string;
  classification: string;
  specialization: string;
  /** "Classification, Specialization", the same text the NPI Registry shows. */
  label: string;
}

const BY_CODE = new Map<string, Taxonomy>(
  TAXONOMY_ROWS.map(([code, group, classification, specialization]) => [
    code,
    { code, group, classification, specialization, label: specialization ? `${classification}, ${specialization}` : classification },
  ]),
);

export function taxonomy(code: string | null | undefined): Taxonomy | null {
  return code ? (BY_CODE.get(code.trim().toUpperCase()) ?? null) : null;
}

/** Specialty filter options: NUCC groupings, each with its classifications. */
export function specialtyOptions() {
  const groups = new Map<string, Set<string>>();
  for (const t of BY_CODE.values()) {
    if (!groups.has(t.group)) groups.set(t.group, new Set());
    groups.get(t.group)!.add(t.classification);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([group, cls]) => ({ group, specialties: [...cls].sort((a, b) => a.localeCompare(b)) }));
}

/** Taxonomy codes matching a grouping and/or classification (null = no taxonomy filter). */
export function taxonomyCodesFor(filter: { group?: string; specialty?: string }): string[] | null {
  if (!filter.group && !filter.specialty) return null;
  return [...BY_CODE.values()]
    .filter((t) => (!filter.group || t.group === filter.group) && (!filter.specialty || t.classification === filter.specialty))
    .map((t) => t.code);
}
