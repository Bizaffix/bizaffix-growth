import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompassLeadSchema, InboundLeadSchema, compassToInbound, inboundToLead } from './inbound';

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
