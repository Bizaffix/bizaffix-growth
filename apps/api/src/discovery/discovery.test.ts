import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapPlace } from './places.client';
import { signalsFor, WEBSITE_NOT_LISTED } from './discovery.service';

const raw = {
  id: 'ChIJ123',
  displayName: { text: 'Smile Dental' },
  formattedAddress: '1 High St, London, UK',
  addressComponents: [
    { longText: 'London', types: ['postal_town'] },
    { longText: 'United Kingdom', types: ['country', 'political'] },
  ],
  rating: 3.5,
  userRatingCount: 80,
  primaryTypeDisplayName: { text: 'Dentist' },
  types: ['dentist', 'health'],
  businessStatus: 'OPERATIONAL',
};

test('maps a Places API (New) result', () => {
  const p = mapPlace(raw);
  assert.equal(p.placeId, 'ChIJ123');
  assert.equal(p.name, 'Smile Dental');
  assert.equal(p.city, 'London');
  assert.equal(p.country, 'United Kingdom');
  assert.equal(p.category, 'Dentist');
  assert.equal(p.website, null);
});

test('flags sales opportunities', () => {
  const s = signalsFor(mapPlace(raw));
  assert.ok(s.includes('No website'));
  assert.ok(s.some((x) => x.startsWith('Low rating')));
  assert.ok(s.some((x) => x.startsWith('Established')));
  assert.ok(signalsFor(mapPlace({ ...raw, websiteUri: 'https://facebook.com/smile' })).some((x) => x.includes('social page')));
});

import { buildOverpassQuery, mapElement, tagsForQuery } from './osm.client';

test('OSM: plain-language queries map to OSM tags', () => {
  assert.deepEqual(tagsForQuery('Dental clinics'), [['amenity', 'dentist'], ['healthcare', 'dentist']]);
  assert.deepEqual(tagsForQuery('real estate agency')?.[0], ['office', 'estate_agent']);
  assert.deepEqual(tagsForQuery('travel agency')?.[0], ['shop', 'travel_agency']);
  assert.deepEqual(tagsForQuery('law firm')?.[0], ['office', 'lawyer']);
  assert.equal(tagsForQuery('Acme Widgets'), null);
});

test('OSM: builds area and bbox queries; name fallback is sanitized', () => {
  const q = buildOverpassQuery('dentist', { areaId: 3600004479752 }, 50);
  assert.ok(q.includes('area(id:3600004479752)->.a;'));
  assert.ok(q.includes('nwr["amenity"="dentist"]["name"](area.a);'));
  assert.ok(q.endsWith('out center tags 50;'));
  const b = buildOverpassQuery('Acme "x"); out;', { bbox: [1, 2, 3, 4] });
  assert.ok(b.includes('nwr["name"~"Acme x out",i]'), b);
  assert.ok(b.includes('(1,2,3,4);'));
});

test('OSM: maps an element like a Places result', () => {
  const p = mapElement(
    { type: 'node', id: 42, tags: { name: 'عيادة', 'name:en': 'Smile Clinic', amenity: 'dentist', website: 'smile.ae', phone: '+971 4 123 4567', 'addr:street': 'Beach Rd', 'addr:housenumber': '5' } },
    { city: 'Dubai', country: 'United Arab Emirates' },
  )!;
  assert.equal(p.placeId, 'osm:node/42');
  assert.equal(p.name, 'Smile Clinic');
  assert.equal(p.website, 'https://smile.ae');
  assert.equal(p.category, 'Dentist');
  assert.equal(p.city, 'Dubai');
  assert.equal(p.address, '5 Beach Rd');
  assert.equal(p.rating, null);
  assert.equal(p.mapsUrl, 'https://www.openstreetmap.org/node/42');
  assert.equal(mapElement({ type: 'node', id: 1, tags: { amenity: 'dentist' } }, { city: null, country: null }), null, 'unnamed places are skipped');
});

test('OSM: a missing website tag means unknown, not "No website"', () => {
  const ctx = { city: 'Dubai', country: 'United Arab Emirates' };
  const el = (tags: Record<string, string>) => mapElement({ type: 'node', id: 7, tags: { name: 'Nagem Dental Center', amenity: 'dentist', ...tags } }, ctx)!;

  const bare = el({});
  assert.equal(bare.website, null);
  assert.equal(bare.websiteUnknown, true);
  const signals = signalsFor(bare);
  assert.ok(!signals.includes('No website'), 'must not claim the business has no website');
  assert.ok(signals.includes(WEBSITE_NOT_LISTED));

  // Google leaves websiteUnknown unset: there a missing website is a real signal.
  assert.ok(signalsFor(mapPlace(raw)).includes('No website'));

  assert.equal(el({ 'contact:url': 'nagem.ae' }).website, 'https://nagem.ae');
  assert.equal(el({ 'operator:website': 'https://group.example/' }).website, 'https://group.example/');
  assert.equal(el({ email: 'info@nagemdental.ae' }).website, 'https://nagemdental.ae', "the business's own email domain");
  assert.equal(el({ email: 'nagemdental@gmail.com' }).website, null, 'a mailbox provider is not their website');
  assert.equal(el({ 'contact:facebook': 'nagemdental' }).website, 'https://www.facebook.com/nagemdental');
  assert.equal(el({ 'contact:instagram': 'https://instagram.com/nagem' }).website, 'https://instagram.com/nagem');
  assert.equal(el({ website: 'nagem.ae' }).websiteUnknown, undefined);
});
