import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

export interface StructuredRequest<T extends z.ZodType> {
  system: string;
  prompt: string;
  schema: T;
  effort?: 'low' | 'medium' | 'high';
  maxTokens?: number;
}

/**
 * Provider-agnostic entry point for every AI agent.
 * Agents only call `structured()`; swapping/adding a provider happens here.
 * When no provider is configured, `enabled` is false and callers fall back to rule-based logic.
 */
@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  private readonly provider = (process.env.LLM_PROVIDER ?? 'anthropic').toLowerCase();
  private readonly model = process.env.LLM_MODEL || 'claude-opus-5-5';
  private readonly anthropic =
    this.provider === 'anthropic' && process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;

  get enabled(): boolean {
    return this.anthropic !== null;
  }

  async structured<T extends z.ZodType>(req: StructuredRequest<T>): Promise<z.infer<T>> {
    if (!this.anthropic) throw new Error('No LLM provider configured');

    try {
      const response = await this.anthropic.beta.messages.parse({
        model: this.model,
        max_tokens: req.maxTokens ?? 16000,
        system: req.system,
        messages: [{ role: 'user', content: req.prompt }],
        output_config: { effort: req.effort ?? 'medium', format: betaZodOutputFormat(req.schema) },
        // If the model declines on a safety classifier, the API retries on a fallback model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });

      if (response.stop_reason === 'refusal') {
        throw new Error(`Model declined the request (${response.stop_details?.category ?? 'unknown'})`);
      }
      if (response.stop_reason === 'max_tokens') throw new Error('Model output was truncated');
      if (response.parsed_output == null) throw new Error('Model returned unparseable output');
      return response.parsed_output as z.infer<T>;
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) {
        this.logger.error('Anthropic API key is invalid');
      } else if (error instanceof Anthropic.RateLimitError) {
        this.logger.warn('Anthropic rate limit hit');
      } else if (error instanceof Anthropic.APIError) {
        this.logger.error(`Anthropic API error ${error.status}: ${error.message}`);
      }
      throw error;
    }
  }
}
