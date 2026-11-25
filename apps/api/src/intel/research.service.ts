import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { BIZAFFIX_SERVICES } from '@bizaffix/shared';
import { PrismaService } from '../prisma/prisma.service';
import { LlmService } from '../llm/llm.service';
import { safeFetch } from '../audit/checks/safe-fetch';
import { extractPageFacts, PageFacts, pickResearchPages } from './page-extract';

const SERVICE_KEYS = Object.keys(BIZAFFIX_SERVICES) as [keyof typeof BIZAFFIX_SERVICES, ...(keyof typeof BIZAFFIX_SERVICES)[]];

const ResearchSchema = z.object({
  summary: z.string().describe('2-3 sentences: what the company does and for whom'),
  industry: z.string().describe('Short industry label, e.g. "Healthcare", "Real Estate"'),
  servicesOffered: z.array(z.string()).describe('Main products/services the company sells'),
  targetCustomers: z.string(),
  estimatedSize: z.string().describe('"Small (1-10)", "Small (11-50)", "Medium (51-200)", "Large (200+)" or "Unknown"'),
  locations: z.array(z.string()),
  likelyNeeds: z
    .array(z.object({ service: z.enum(SERVICE_KEYS), reason: z.string() }))
    .describe('Bizaffix services this company plausibly needs, with evidence from the website'),
  talkingPoints: z.array(z.string()).describe('2-4 specific, factual observations a sales rep could mention'),
});
export type CompanyResearch = z.infer<typeof ResearchSchema> & {
  emails: string[];
  phones: string[];
  socialLinks: Record<string, string>;
  technologies: string[];
  pagesAnalyzed: string[];
  generatedBy: 'llm' | 'rules';
};

const SYSTEM = `You are the Company Research Agent for Bizaffix, an agency offering: ${Object.values(BIZAFFIX_SERVICES).join(', ')}.
From the website text provided, build a factual company profile.
Rules: use only information present in the text; write "Unknown" when the text does not say; never guess revenue or employee names.
"likelyNeeds" must be grounded in something observable (e.g. no online booking, outdated design cues, no chat, thin content).`;

@Injectable()
export class ResearchService {
  private readonly logger = new Logger(ResearchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
  ) {}

  async research(organizationId: string, leadId: string): Promise<CompanyResearch> {
    const lead = await this.prisma.lead.findFirstOrThrow({
      where: { id: leadId, organizationId },
      include: { company: true },
    });
    const company = lead.company;
    if (!company.website) throw new Error('Company has no website to research');

    const home = await safeFetch(company.website);
    if (home.status >= 400) throw new Error(`Website returned HTTP ${home.status}`);
    const homeFacts = extractPageFacts(home.body, home.finalUrl);
    const pages: { url: string; facts: PageFacts }[] = [{ url: home.finalUrl, facts: homeFacts }];

    for (const url of pickResearchPages(homeFacts.internalLinks, home.finalUrl)) {
      try {
        const r = await safeFetch(url, { timeoutMs: 10_000 });
        if (r.status < 400) pages.push({ url: r.finalUrl, facts: extractPageFacts(r.body, r.finalUrl) });
      } catch (e) {
        this.logger.debug(`Skipping ${url}: ${(e as Error).message}`);
      }
    }

    const merged = {
      emails: unique(pages.flatMap((p) => p.facts.emails)),
      phones: unique(pages.flatMap((p) => p.facts.phones)),
      socialLinks: Object.assign({}, ...pages.map((p) => p.facts.socialLinks).reverse()) as Record<string, string>,
      technologies: unique(pages.flatMap((p) => p.facts.technologies)),
      pagesAnalyzed: pages.map((p) => p.url),
    };

    let profile: z.infer<typeof ResearchSchema>;
    let generatedBy: 'llm' | 'rules' = 'rules';
    if (this.llm.enabled) {
      try {
        const corpus = pages
          .map((p) => `### ${p.url}\nTitle: ${p.facts.title}\nDescription: ${p.facts.description}\n${p.facts.text.slice(0, 6000)}`)
          .join('\n\n');
        profile = await this.llm.structured({
          system: SYSTEM,
          prompt: `Company: ${company.name}\nKnown location: ${[company.city, company.country].filter(Boolean).join(', ') || 'unknown'}\nTechnologies detected: ${merged.technologies.join(', ') || 'none'}\n\nWebsite content:\n${corpus}`,
          schema: ResearchSchema,
          effort: 'low',
          maxTokens: 8000,
        });
        generatedBy = 'llm';
      } catch (e) {
        this.logger.warn(`LLM research failed, using rules: ${(e as Error).message}`);
        profile = ruleBasedProfile(homeFacts, merged.technologies, company.industry);
      }
    } else {
      profile = ruleBasedProfile(homeFacts, merged.technologies, company.industry);
    }

    const research: CompanyResearch = { ...profile, ...merged, generatedBy };

    await this.prisma.$transaction(async (tx) => {
      await tx.company.update({
        where: { id: company.id },
        data: {
          researchData: research as object,
          researchedAt: new Date(),
          socialLinks: Object.keys(merged.socialLinks).length ? merged.socialLinks : undefined,
          // Only fill blanks — never overwrite what a human entered.
          industry: company.industry ?? (profile.industry && profile.industry !== 'Unknown' ? profile.industry : undefined),
          description: company.description ?? profile.summary,
          size: company.size ?? (profile.estimatedSize !== 'Unknown' ? profile.estimatedSize : undefined),
          phone: company.phone ?? merged.phones[0],
        },
      });
      await tx.activity.create({
        data: {
          organizationId,
          leadId,
          type: 'RESEARCH',
          content: `Company research completed (${pages.length} page(s) analyzed${generatedBy === 'llm' ? ', AI profile' : ''}).`,
          actorType: 'AGENT',
          actorId: 'company-research',
        },
      });
    });
    return research;
  }
}

function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

/** Profile from page metadata only — used when no LLM is configured. */
export function ruleBasedProfile(home: PageFacts, technologies: string[], industry: string | null): z.infer<typeof ResearchSchema> {
  const likelyNeeds: z.infer<typeof ResearchSchema>['likelyNeeds'] = [];
  if (!technologies.some((t) => ['Intercom', 'Tawk.to', 'HubSpot'].includes(t))) {
    likelyNeeds.push({ service: 'AI_AUTOMATION', reason: 'No live chat or assistant detected on the website.' });
  }
  if (technologies.includes('Wix') || technologies.includes('Squarespace')) {
    likelyNeeds.push({ service: 'WEBSITE_REDESIGN', reason: 'Site runs on a template builder, which limits growth and SEO.' });
  }
  if (!technologies.some((t) => t.startsWith('Google'))) {
    likelyNeeds.push({ service: 'SEO', reason: 'No analytics tracking detected, so marketing performance is likely unmeasured.' });
  }
  return {
    summary: home.description || home.title || 'No description available on the website.',
    industry: industry ?? 'Unknown',
    servicesOffered: [],
    targetCustomers: 'Unknown',
    estimatedSize: 'Unknown',
    locations: [],
    likelyNeeds,
    talkingPoints: [],
  };
}
