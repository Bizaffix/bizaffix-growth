import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { REPLY_CLASSES, type ReplyClass } from '@bizaffix/shared';
import { LlmService } from '../llm/llm.service';
import { AgentRunService } from '../agents/agent-run.service';
import { classifyReplyByRules, InboundSignals } from './outreach.utils';

const ClassSchema = z.object({
  category: z.enum(REPLY_CLASSES).describe(
    'INTERESTED = wants to talk/meet or positive; QUESTION = asks something (price, details) without committing; NOT_INTERESTED = declines; OUT_OF_OFFICE = auto-reply/away; UNSUBSCRIBE = asks to stop/remove; WRONG_PERSON = not the right contact or left the company; BOUNCE = delivery failure; OTHER = anything else',
  ),
  reason: z.string().describe('One short sentence explaining the choice, quoting the key words'),
});

const SYSTEM = `You classify replies to B2B sales outreach for Bizaffix.
Read only the reply text given (quoted history is already removed). Pick exactly one category.
If someone both declines and asks to be removed, choose UNSUBSCRIBE. If they ask a question and also want to talk, choose INTERESTED.`;

@Injectable()
export class ClassifierService {
  private readonly logger = new Logger(ClassifierService.name);

  constructor(
    private readonly llm: LlmService,
    private readonly agentRuns: AgentRunService,
  ) {}

  async classify(organizationId: string, input: InboundSignals & { leadId?: string | null }): Promise<{ category: ReplyClass; reason: string; by: 'llm' | 'rules' }> {
    const rules = classifyReplyByRules(input);
    // Mail-server facts beat language understanding: bounces and auto-replies are decided by rules.
    if (rules.category === 'BOUNCE' || (rules.category === 'OUT_OF_OFFICE' && input.autoSubmitted)) return { ...rules, by: 'rules' };
    if (!this.llm.enabled || !input.text.trim()) return { ...rules, by: 'rules' };
    try {
      const out = await this.agentRuns.run(organizationId, 'reply-classifier', { leadId: input.leadId ?? null }, () =>
        this.llm.structured({
          system: SYSTEM,
          prompt: `Subject: ${input.subject}\nFrom: ${input.from}\n\nReply:\n${input.text.slice(0, 4000)}`,
          schema: ClassSchema,
          effort: 'low',
          maxTokens: 1000,
        }),
      );
      return { category: out.category, reason: out.reason, by: 'llm' };
    } catch (e) {
      this.logger.warn(`AI classifier failed, using rules: ${(e as Error).message}`);
      return { ...rules, by: 'rules' };
    }
  }
}
