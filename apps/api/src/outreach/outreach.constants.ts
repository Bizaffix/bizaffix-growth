export const OUTREACH_QUEUE = 'outreach';

export type OutreachJob =
  /** Every minute: start due sequence steps and send queued messages. */
  | { kind: 'tick' }
  /** Every 2 minutes: read new replies from the IMAP inbox. */
  | { kind: 'inbox' }
  /** Prepare (write) the current step's message for one enrollment. */
  | { kind: 'prepare'; enrollmentId: string };

/** Lead stages that may be moved forward automatically by outreach events. */
export const EARLY_STAGES = ['DISCOVERED', 'QUALIFIED'] as const;
export const PRE_INTEREST_STAGES = ['DISCOVERED', 'QUALIFIED', 'OUTREACH'] as const;
