import { test } from 'node:test';
import assert from 'node:assert/strict';
import { domainLabel, isOwnCompany, nameKey, ownDomainsFromEnv, workEmailDomain } from './own-company';

const own = { name: 'Bizaffix', domains: ['bizaffix.org'] };

test('the organization itself is recognised by its website name, whatever the ending', () => {
  assert.equal(isOwnCompany(own, { name: 'bizaffix.com', website: 'https://www.bizaffix.com/' }), true);
  assert.equal(isOwnCompany(own, { name: 'Some agency', website: 'bizaffix.com.pk' }), true);
  assert.equal(isOwnCompany(own, { name: 'Some agency', website: 'https://app.bizaffix.com/pricing' }), true);
});

test('a website on one of its own domains is recognised, subdomains included', () => {
  const o = { name: 'Bizaffix', domains: ['getgrowth.io'] };
  assert.equal(isOwnCompany(o, { name: 'Growth', website: 'getgrowth.io' }), true);
  assert.equal(isOwnCompany(o, { name: 'Growth', website: 'https://blog.getgrowth.io' }), true);
  assert.equal(isOwnCompany(o, { name: 'Growth', website: 'notgetgrowth.io' }), false);
});

test('the same name without a website is recognised, with or without the legal form', () => {
  assert.equal(isOwnCompany(own, { name: 'Bizaffix' }), true);
  assert.equal(isOwnCompany(own, { name: 'BIZAFFIX LLC' }), true);
  assert.equal(isOwnCompany({ name: 'Bizaffix (Pvt.) Ltd', domains: [] }, { name: 'bizaffix' }), true);
});

test('other companies stay leads', () => {
  assert.equal(isOwnCompany(own, { name: 'Acme', website: 'acme.io' }), false);
  assert.equal(isOwnCompany(own, { name: 'Bizaffix Partners', website: 'bizaffixpartners.com' }), false);
  assert.equal(isOwnCompany(own, { name: 'Ada Shah' }), false);
  assert.equal(isOwnCompany(own, { name: 'Acme', website: 'not a url' }), false);
});

test('a very short organization name decides nothing by itself', () => {
  const o = { name: 'AB', domains: ['ab-studio.com'] };
  assert.equal(isOwnCompany(o, { name: 'AB', website: 'ab.com' }), false);
  assert.equal(isOwnCompany(o, { name: 'AB Studio', website: 'ab-studio.com' }), true);
});

test('helpers', () => {
  assert.equal(nameKey('Bizaffix (Pvt.) Ltd'), 'bizaffix');
  assert.equal(domainLabel('app.bizaffix.com'), 'bizaffix');
  assert.equal(domainLabel('bizaffix.co.uk'), 'bizaffix');
  assert.equal(domainLabel('co.uk'), 'co');
  assert.equal(workEmailDomain('Umar@Bizaffix.org'), 'bizaffix.org');
  assert.equal(workEmailDomain('someone@gmail.com'), null);
  assert.deepEqual(ownDomainsFromEnv('bizaffix.com, https://www.getbizaffix.com/ ,,'), ['bizaffix.com', 'getbizaffix.com']);
  assert.deepEqual(ownDomainsFromEnv(''), []);
});
