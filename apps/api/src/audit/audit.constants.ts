export const AUDIT_QUEUE = 'website-audit';
export interface AuditJobData {
  auditId: string;
  organizationId: string;
  leadId?: string;
}
