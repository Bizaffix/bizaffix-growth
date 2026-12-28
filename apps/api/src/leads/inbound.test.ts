import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompassLeadSchema, InboundLeadSchema, compassToInbound, inboundToLead, repeatEnquiryChanges } from './inbound';

test('a work email gives the company its website; the form page and message go in the notes', () => {
  const lead = inboundToLead(InboundLeadSchema.parse({ name: 'Ada Shah', email: 'Ada@Acme.io', company: 'Acme', phone: '+1 555 0100', message: 'We need an app.', page: '/contact' }));
  assert.deepEqual(lead.company, { name: 'Acme', website: 'acme.io', phone: '+1 555 0100' });
  assert.deepEqual(lead.contact, { name: 'Ada Shah', email: 'ada@acme.io', phone: '+1 555 0100' });
  assert.equal(lead.source, 'website');
  assert.equal(lead.notes, 'Website contact form, page /contact.\nWebsite acme.io is assumed from the email address.\nWe need an app.');
});

test('a free mailbox gives no website, and the person stands in for the company', () => {
  const lead = inboundToLead(InboundLeadSchema.parse({ name: 'Ada Shah', email: 'ada@gmail.com', phone: '', company: '', emailVerified: false }));
  assert.deepEqual(lead.company, { name: 'Ada Shah' });
  assert.deepEqual(lead.contact, { name: 'Ada Shah', email: 'ada@gmail.com' });
  assert.equal(lead.notes, 'Website contact form.\nThe email address was not verified.');
});

test('the form needs a name and a real email', () => {
  assert.equal(InboundLeadSchema.safeParse({ name: '', email: 'a@b.co' }).success, false);
  assert.equal(InboundLeadSchema.safeParse({ name: 'Ada', email: 'not-an-email' }).success, false);
});

test('a Compass lead keeps its summary and recommended services, and drops the transcript', () => {
  const body = CompassLeadSchema.parse({
    name: 'Ada',
    email: 'ada@clinic.org',
    phone: '+1 555 0100',
    company: '',
    note: 'From Bizaffix Compass.',
    submittedAt: '2026-12-28T10:00:00.000Z',
    problemSummary: 'A patient portal.',
    recommendedServices: ['Product design', 'Compliance'],
    assessment: { profile: {} },
    transcript: [{ role: 'user', text: 'hi' }],
  });
  const lead = inboundToLead(compassToInbound(body));
  assert.equal(lead.source, 'compass');
  assert.equal(lead.interestedService, 'Product design, Compliance');
  assert.equal(lead.company.website, 'clinic.org');
  assert.equal(lead.notes, 'Bizaffix Compass.\nWebsite clinic.org is assumed from the email address.\nNeed: A patient portal.\nRecommended: Product design, Compliance\nFrom Bizaffix Compass.');
});

const form = (extra: object = {}) => inboundToLead(InboundLeadSchema.parse({ name: 'Umar Sohail', email: 'umar@gmail.com', phone: '+92 300 0000000', service: 'Product design', source: 'compass', ...extra }));

test('someone who writes again moves an early-stage lead to Interested and fills the empty fields', () => {
  const c = repeatEnquiryChanges({ stage: 'OUTREACH', interestedService: null }, { name: 'Umer', phone: null, consentSource: null }, form(), 'Wrote to us');
  assert.equal(c.toInterested, true);
  assert.equal(c.interestedService, 'Product design');
  assert.deepEqual(c.contact, { phone: '+92 300 0000000', consentSource: 'Wrote to us' });
  assert.equal(c.nameNote, 'The contact is saved as Umer.');
});

test('a repeat enquiry never overwrites saved details or moves a later stage back', () => {
  const c = repeatEnquiryChanges({ stage: 'PROPOSAL', interestedService: 'Hardware' }, { name: 'umar sohail', phone: '111', consentSource: 'Earlier' }, form(), 'Wrote to us');
  assert.equal(c.toInterested, false);
  assert.equal(c.interestedService, undefined);
  assert.deepEqual(c.contact, {});
  assert.equal(c.nameNote, undefined);
});

test('a colleague who joins a company lead has no saved contact to update', () => {
  const c = repeatEnquiryChanges({ stage: 'DISCOVERED', interestedService: null }, null, form());
  assert.equal(c.toInterested, true);
  assert.equal(c.contact, null);
  assert.equal(c.nameNote, undefined);
});
