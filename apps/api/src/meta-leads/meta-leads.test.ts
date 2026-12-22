import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { extractLeadgenEvents, mapMetaLead, verifyMetaSignature } from './meta-leads.utils';
import { metaLeadsConfig } from './meta-leads.config';
import { CreateLeadSchema } from '../leads/leads.schemas';

const SECRET = 'test-app-secret';
const sign = (body: string | Buffer, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

test('verifyMetaSignature accepts only the HMAC of the exact body', () => {
  const body = Buffer.from(JSON.stringify({ object: 'page', entry: [] }));
  assert.equal(verifyMetaSignature(SECRET, body, sign(body)), true);
  assert.equal(verifyMetaSignature(SECRET, body, sign(body, 'another-secret')), false);
  assert.equal(verifyMetaSignature(SECRET, Buffer.from(`${body.toString()} `), sign(body)), false, 'changed body');
  assert.equal(verifyMetaSignature(SECRET, body, sign(body).replace('sha256=', 'sha1=')), false, 'wrong scheme');
  assert.equal(verifyMetaSignature(SECRET, body, sign(body).slice(0, -2)), false, 'truncated');
  assert.equal(verifyMetaSignature(SECRET, body, undefined), false, 'unsigned');
  assert.equal(verifyMetaSignature(SECRET, undefined, sign(body)), false, 'no raw body');
  assert.equal(verifyMetaSignature('', body, sign(body, '')), false, 'no secret configured rejects everything');
});

test('extractLeadgenEvents reads leadgen changes and skips everything else', () => {
  const events = extractLeadgenEvents({
    object: 'page',
    entry: [
      {
        id: '111',
        changes: [
          { field: 'leadgen', value: { leadgen_id: '9001', page_id: '111', form_id: '77', ad_id: '55' } },
          { field: 'leadgen', value: { leadgen_id: '9001', page_id: '111' } },
          { field: 'feed', value: { leadgen_id: '9002' } },
          { field: 'leadgen', value: { leadgen_id: 'not-a-number', page_id: '111' } },
          { field: 'leadgen', value: { leadgen_id: 9003 } },
        ],
      },
    ],
  });
  assert.deepEqual(events, [
    { leadgenId: '9001', pageId: '111', formId: '77', adId: '55' },
    { leadgenId: '9003', pageId: '111', formId: null, adId: null },
  ]);
  assert.deepEqual(extractLeadgenEvents({ object: 'whatsapp_business_account', entry: [] }), []);
  assert.deepEqual(extractLeadgenEvents(null), []);
});

test('mapMetaLead maps a business lead form to company + contact', () => {
  const m = mapMetaLead({
    id: '9001',
    created_time: '2026-11-25T09:30:00+0000',
    form_id: '77',
    platform: 'fb',
    field_data: [
      { name: 'full_name', values: ['Sara Khan'] },
      { name: 'work_email', values: ['Sara.Khan@AcmeDental.com'] },
      { name: 'phone_number', values: ['+971501234567'] },
      { name: 'company_name', values: ['Acme Dental'] },
      { name: 'job_title', values: ['Practice Manager'] },
      { name: 'city', values: ['Dubai'] },
      { name: 'What do you need help with?', values: ['New website'] },
    ],
  });
  assert.equal(m.source, 'facebook_lead_ad');
  assert.deepEqual(m.company, { name: 'Acme Dental', website: 'acmedental.com', city: 'Dubai', phone: '+971501234567' });
  assert.deepEqual(m.contact, { name: 'Sara Khan', title: 'Practice Manager', email: 'sara.khan@acmedental.com', phone: '+971501234567' });
  assert.equal(m.websiteFromEmail, true);
  assert.match(m.notes, /Facebook lead form, submitted 2026-11-25/);
  assert.match(m.notes, /What do you need help with\?: New website/);
  assert.match(m.notes, /assumed from the email address/);
  // The result is a valid input for LeadsService.create.
  const input = CreateLeadSchema.parse({ company: m.company, contact: m.contact, source: m.source, notes: m.notes });
  assert.equal(input.contact?.email, 'sara.khan@acmedental.com');
  assert.equal(input.source, 'facebook_lead_ad');
});

test('mapMetaLead handles Instagram, personal mailboxes and missing fields', () => {
  const ig = mapMetaLead({
    id: '9002',
    platform: 'ig',
    field_data: [
      { name: 'first_name', values: ['Omar'] },
      { name: 'last_name', values: ['Farooq'] },
      { name: 'email', values: ['omar.f@gmail.com'] },
    ],
  });
  assert.equal(ig.source, 'instagram_lead_ad');
  assert.equal(ig.platformLabel, 'Instagram');
  // No company question: the person is the company; a Gmail address is not a company website.
  assert.deepEqual(ig.company, { name: 'Omar Farooq' });
  assert.deepEqual(ig.contact, { name: 'Omar Farooq', email: 'omar.f@gmail.com' });
  assert.equal(ig.websiteFromEmail, false);

  const explicit = mapMetaLead({ id: '9003', field_data: [{ name: 'email', values: ['a@gmail.com'] }, { name: 'website', values: ['https://shop.example.com/'] }] });
  assert.equal(explicit.company.website, 'https://shop.example.com/');
  assert.equal(explicit.contact.name, 'a');
  assert.equal(explicit.source, 'facebook_lead_ad', 'platform defaults to Facebook');

  const bad = mapMetaLead({ id: '9004', field_data: [{ name: 'email', values: ['not an email'] }, { name: 'phone_number', values: ['0300 1234567'] }] });
  assert.equal(bad.contact.email, undefined);
  assert.equal(bad.contact.name, 'Facebook lead');
  assert.equal(bad.contact.phone, '0300 1234567');
  assert.match(bad.notes, /Email as typed \(not valid\): not an email/);
  assert.doesNotThrow(() => CreateLeadSchema.parse({ company: bad.company, contact: bad.contact, source: bad.source, notes: bad.notes }));

  assert.doesNotThrow(() => mapMetaLead({ id: '9005' }));
});

test('metaLeadsConfig reports what is missing and builds the webhook URL', () => {
  const keys = ['META_VERIFY_TOKEN', 'META_APP_SECRET', 'META_PAGE_ACCESS_TOKEN', 'META_PAGE_ID', 'META_ORGANIZATION_ID', 'META_GRAPH_BASE_URL', 'PUBLIC_API_URL'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    process.env.PUBLIC_API_URL = 'https://api.example.com/api/';
    process.env.META_VERIFY_TOKEN = 'v';
    let cfg = metaLeadsConfig();
    assert.equal(cfg.ready, false);
    assert.deepEqual(cfg.missing, ['META_APP_SECRET', 'META_PAGE_ACCESS_TOKEN', 'META_PAGE_ID', 'META_ORGANIZATION_ID']);
    assert.equal(cfg.webhookUrl, 'https://api.example.com/api/integrations/meta/webhook');
    assert.equal(cfg.graphBaseUrl, 'https://graph.facebook.com');
    Object.assign(process.env, { META_APP_SECRET: 's', META_PAGE_ACCESS_TOKEN: 't', META_PAGE_ID: '111', META_ORGANIZATION_ID: 'org' });
    cfg = metaLeadsConfig();
    assert.equal(cfg.ready, true);
    assert.equal(cfg.sequenceId, process.env.META_SEQUENCE_ID?.trim() || null);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
