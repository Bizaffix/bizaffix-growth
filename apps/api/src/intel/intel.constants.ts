export const INTEL_QUEUE = 'lead-intel';
export type IntelJob =
  | { kind: 'research'; organizationId: string; leadId: string; thenQualify?: boolean }
  | { kind: 'qualify'; organizationId: string; leadId: string };
