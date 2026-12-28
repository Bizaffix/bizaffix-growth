import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { LEAD_SOURCE_GROUPS, LEAD_STAGES } from '@bizaffix/shared';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { domainOf, normalizeUrl } from '../common/url';
import { AuthUser } from '../auth/decorators';
import { CreateLeadInput, ListLeadsInput, UpdateLeadInput } from './leads.schemas';
import { repeatEnquiryChanges } from './inbound';
import { WebhooksService } from '../webhooks/webhooks.service';
import { isOwnCompany, ownDomainsFromEnv, workEmailDomain } from './own-company';

const leadListInclude = {
  company: { select: { id: true, name: true, domain: true, website: true, industry: true, country: true, city: true, source: true } },
  owner: { select: { id: true, name: true } },
} satisfies Prisma.LeadInclude;

/** A lead's source is its latest enquiry's, or else where its company first came from. */
function sourceFilter(key: NonNullable<ListLeadsInput['source']>): Prisma.LeadWhereInput[] {
  const sources = [...LEAD_SOURCE_GROUPS.find((g) => g.key === key)!.sources];
  return [{ lastInboundSource: { in: sources } }, { lastInboundSource: null, company: { source: { in: sources } } }];
}

@Injectable()
export class LeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: WebhooksService,
  ) {}

  async list(orgId: string, q: ListLeadsInput) {
    const where: Prisma.LeadWhereInput = {
      organizationId: orgId,
      ...(q.stage && { stage: q.stage }),
      ...(q.priority && { priority: q.priority }),
      ...(q.source && { OR: sourceFilter(q.source) }),
      ...(q.q && {
        company: {
          OR: [
            { name: { contains: q.q, mode: 'insensitive' } },
            { domain: { contains: q.q, mode: 'insensitive' } },
          ],
        },
      }),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.lead.findMany({
        where,
        include: leadListInclude,
        orderBy: { updatedAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.lead.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  async get(orgId: string, id: string) {
    const lead = await this.prisma.lead.findFirst({
      where: { id, organizationId: orgId },
      include: {
        ...leadListInclude,
        company: {
          include: {
            contacts: { orderBy: { createdAt: 'asc' } },
            audits: {
              orderBy: { createdAt: 'desc' },
              take: 5,
              select: { id: true, url: true, status: true, overallScore: true, createdAt: true },
            },
          },
        },
        activities: { orderBy: { createdAt: 'desc' }, take: 100 },
      },
    });
    if (!lead) throw new NotFoundException('Lead not found');
    return lead;
  }

  /**
   * Creates a lead. The company is deduplicated by domain within the organization:
   * if the company already exists it is reused, and an open lead for it is rejected.
   */
  /**
   * `sourceRef` (e.g. "npi:1234567890") also deduplicates companies that have no website:
   * the company with that reference is reused, and concurrent creates for it are serialized.
   */
  async create(user: AuthUser, input: CreateLeadInput, opts: { sourceRef?: string } = {}) {
    const orgId = user.organizationId;
    const website = input.company.website ? normalizeUrl(input.company.website).origin : undefined;
    const domain = website ? domainOf(website) : null;
    const { sourceRef } = opts;
    await this.assertNotOwnCompany(orgId, input.company);

    const created = await this.prisma.$transaction(async (tx) => {
      if (sourceRef) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orgId}), hashtext(${sourceRef}))`;
      let company = domain
        ? await tx.company.findUnique({ where: { organizationId_domain: { organizationId: orgId, domain } } })
        : null;
      if (!company && sourceRef) company = await tx.company.findFirst({ where: { organizationId: orgId, sourceRef } });

      if (company) {
        const openLead = await tx.lead.findFirst({
          where: { companyId: company.id, stage: { notIn: ['WON', 'LOST'] } },
          select: { id: true },
        });
        if (openLead) {
          throw new ConflictException({ message: 'An open lead already exists for this company', leadId: openLead.id });
        }
      } else {
        const { website: _w, ...rest } = input.company;
        company = await tx.company.create({
          data: { ...rest, organizationId: orgId, website, domain, source: input.source, sourceRef },
        });
      }

      if (input.contact) {
        await tx.contact.create({ data: { ...input.contact, organizationId: orgId, companyId: company.id } });
      }

      const lead = await tx.lead.create({
        data: {
          organizationId: orgId,
          companyId: company.id,
          priority: input.priority,
          dealValue: input.dealValue,
          interestedService: input.interestedService,
          notes: input.notes,
          ownerId: user.userId,
        },
        include: leadListInclude,
      });

      await tx.activity.create({
        data: {
          organizationId: orgId,
          leadId: lead.id,
          type: 'CREATED',
          content: `Lead created (source: ${input.source})`,
          actorId: user.userId,
        },
      });
      return lead;
    });
    await this.webhooks.emitLead(orgId, 'lead.created', created.id, { source: input.source });
    return created;
  }

  /** The organization using the app is never its own lead, whichever way the lead arrives. */
  private async assertNotOwnCompany(orgId: string, company: { name: string; website?: string }) {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true, members: { where: { role: 'ADMIN' }, select: { user: { select: { email: true } } } } },
    });
    if (!org) return;
    const adminDomains = org.members.map((m) => workEmailDomain(m.user.email)).filter((d): d is string => !!d);
    const domains = [...new Set([...adminDomains, ...ownDomainsFromEnv()])];
    if (isOwnCompany({ name: org.name, domains }, company)) {
      throw new BadRequestException(`${company.name} is your own company, so it was not added as a lead.`);
    }
  }

  /**
   * For enquiries people send themselves (website forms, Compass): someone who writes again joins
   * their open lead instead of failing or making a second lead. That lead moves to the top of the
   * CRM (updatedAt), becomes Interested if it was at an earlier stage, shows the enquiry's source,
   * and has its empty phone and "interested in" filled from the form.
   */
  async createOrMerge(user: AuthUser, input: CreateLeadInput, opts: { consentSource?: string; label?: string } = {}): Promise<{ leadId: string; merged: boolean }> {
    const orgId = user.organizationId;
    const open = { stage: { notIn: ['WON', 'LOST'] } } satisfies Prisma.LeadWhereInput;
    const email = input.contact?.email;
    const consent = opts.consentSource ? { consentSource: opts.consentSource } : {};
    const inbound = { lastInboundSource: input.source, lastInboundAt: new Date() };
    let leadId: string | undefined;
    let newContact = false;
    let contact: { id: string; name: string; phone: string | null; consentSource: string | null } | null = null;

    if (email) {
      const known = await this.prisma.contact.findFirst({
        where: { organizationId: orgId, email: { equals: email, mode: 'insensitive' }, company: { leads: { some: open } } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, phone: true, consentSource: true, company: { select: { leads: { where: open, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true } } } } },
      });
      leadId = known?.company.leads[0]?.id;
      if (leadId) contact = known;
    }
    if (!leadId) {
      try {
        const lead = await this.create(user, input);
        if (email && opts.consentSource) {
          await this.prisma.contact.updateMany({ where: { companyId: lead.companyId, email, consentSource: null }, data: consent });
        }
        await this.prisma.lead.update({ where: { id: lead.id }, data: inbound });
        return { leadId: lead.id, merged: false };
      } catch (e) {
        // create() refuses a second open lead for the same company website: a colleague joins that lead.
        leadId = e instanceof ConflictException ? (e.getResponse() as { leadId?: string }).leadId : undefined;
        if (!leadId) throw e;
        newContact = true;
      }
    }

    const lead = await this.prisma.lead.findUniqueOrThrow({ where: { id: leadId }, select: { companyId: true, stage: true, interestedService: true } });
    if (newContact && input.contact) {
      await this.prisma.contact.create({ data: { ...input.contact, ...consent, organizationId: orgId, companyId: lead.companyId } });
    }
    const label = opts.label ?? input.source;
    const changes = repeatEnquiryChanges(lead, contact, input, opts.consentSource);
    if (contact && changes.contact && Object.keys(changes.contact).length) {
      await this.prisma.contact.update({ where: { id: contact.id }, data: changes.contact });
    }
    // Also sets updatedAt, which is what the CRM list is sorted by.
    await this.prisma.lead.update({
      where: { id: leadId },
      data: { ...inbound, ...(changes.toInterested && { stage: 'INTERESTED' }), ...(changes.interestedService && { interestedService: changes.interestedService }) },
    });
    const who = input.contact?.name ?? input.company.name;
    const lines = [`${who} wrote again (${label}).`, changes.nameNote, input.notes].filter(Boolean);
    await this.prisma.activity.create({
      data: { organizationId: orgId, leadId, type: 'NOTE', content: lines.join('\n'), actorType: 'SYSTEM', actorId: input.source },
    });
    if (changes.toInterested) {
      await this.prisma.activity.create({
        data: {
          organizationId: orgId,
          leadId,
          type: 'STAGE_CHANGE',
          content: `Stage changed from ${lead.stage} to INTERESTED (wrote to us through ${label})`,
          meta: { from: lead.stage, to: 'INTERESTED' },
          actorType: 'SYSTEM',
          actorId: input.source,
        },
      });
      await this.webhooks.emitLead(orgId, 'lead.stage_changed', leadId, { from: lead.stage, to: 'INTERESTED', by: input.source });
    }
    return { leadId, merged: true };
  }

  async update(user: AuthUser, id: string, input: UpdateLeadInput) {
    const existing = await this.prisma.lead.findFirst({ where: { id, organizationId: user.organizationId } });
    if (!existing) throw new NotFoundException('Lead not found');

    if (input.ownerId) {
      const member = await this.prisma.membership.findFirst({
        where: { userId: input.ownerId, organizationId: user.organizationId },
      });
      if (!member) throw new NotFoundException('Owner is not a member of this organization');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.update({ where: { id }, data: input, include: leadListInclude });
      if (input.stage && input.stage !== existing.stage) {
        await tx.activity.create({
          data: {
            organizationId: user.organizationId,
            leadId: id,
            type: 'STAGE_CHANGE',
            content: `Stage changed from ${existing.stage} to ${input.stage}`,
            meta: { from: existing.stage, to: input.stage },
            actorId: user.userId,
          },
        });
      }
      return lead;
    });
    if (input.stage && input.stage !== existing.stage) {
      await this.webhooks.emitLead(user.organizationId, 'lead.stage_changed', id, { from: existing.stage, to: input.stage, by: 'user' });
    }
    return updated;
  }

  async addNote(user: AuthUser, id: string, content: string) {
    await this.get(user.organizationId, id);
    return this.prisma.activity.create({
      data: { organizationId: user.organizationId, leadId: id, type: 'NOTE', content, actorId: user.userId },
    });
  }

  async remove(orgId: string, id: string) {
    const { count } = await this.prisma.lead.deleteMany({ where: { id, organizationId: orgId } });
    if (!count) throw new NotFoundException('Lead not found');
    return { deleted: true };
  }

  /** Pipeline board: count and total deal value per stage. */
  async pipeline(orgId: string) {
    const groups = await this.prisma.lead.groupBy({
      by: ['stage'],
      where: { organizationId: orgId },
      _count: { _all: true },
      _sum: { dealValue: true },
    });
    return LEAD_STAGES.map((stage) => {
      const g = groups.find((x) => x.stage === stage);
      return { stage, count: g?._count._all ?? 0, value: Number(g?._sum.dealValue ?? 0) };
    });
  }
}
