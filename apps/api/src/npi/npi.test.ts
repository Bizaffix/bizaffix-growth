import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, displayName, formatPhone, formatZip, parseDate, providerFromApi, providerFromCsv, titleCase, toCsv } from './npi.mapper';
import { registryParams } from './nppes.client';
import { censusCsv, parseCensusCsv } from './geocoder.service';
import { weeklyFileNames } from './nppes-feed.service';
import { specialtyOptions, taxonomy, taxonomyCodesFor } from './taxonomy';

test('formats phones, ZIP codes and dates', () => {
  assert.equal(formatPhone('3076842733'), '307-684-2733');
  assert.equal(formatPhone('307-684-2733'), '307-684-2733');
  assert.equal(formatZip('828342117'), '82834-2117');
  assert.equal(formatZip('82633'), '82633');
  assert.equal(parseDate('12/09/2026')?.toISOString(), '2026-12-09T00:00:00.000Z');
  assert.equal(parseDate('2026-07-02')?.toISOString(), '2026-07-02T00:00:00.000Z');
  assert.equal(parseDate(''), null);
});

test('title-cases capitalised registry names but keeps credentials', () => {
  assert.equal(titleCase("MARY O'NEIL-SMITH"), "Mary O'Neil-Smith");
  assert.equal(titleCase('A KEELER FAMILY DENTAL, LLC'), 'A Keeler Family Dental, LLC');
  assert.equal(titleCase('McDonald'), 'McDonald');
  assert.equal(titleCase('SYLVIA LEE DDS MDS LLC'), 'Sylvia Lee DDS MDS LLC');
  assert.equal(displayName({ entityType: 1, organizationName: null, firstName: 'Ann', lastName: 'Lee', credential: 'MD' }), 'Ann Lee, MD');
});

test('maps an NPI Registry API result', () => {
  const p = providerFromApi({
    number: '1932026614',
    enumeration_type: 'NPI-2',
    basic: {
      organization_name: 'A RENEWED YOU LLC',
      enumeration_date: '2026-07-02',
      last_updated: '2026-11-16',
      authorized_official_first_name: 'BRIAN',
      authorized_official_last_name: 'COTANT',
      authorized_official_title_or_position: 'Dentist',
      authorized_official_telephone_number: '3076842733',
    },
    addresses: [
      { address_purpose: 'MAILING', address_1: 'PO BOX 1', city: 'BUFFALO', state: 'WY', postal_code: '82834' },
      { address_purpose: 'LOCATION', address_1: '620 S. MAIN ST', city: 'BUFFALO', state: 'WY', postal_code: '828342177', telephone_number: '307-684-2733' },
    ],
    practiceLocations: [{ address_1: '1 SECOND ST', city: 'SHERIDAN', state: 'WY', postal_code: '82801' }],
    taxonomies: [
      { code: '1223G0001X', desc: 'Dentist, General Practice', primary: true, license: '1315', state: 'WY' },
      { code: '122300000X', desc: 'Dentist', primary: false },
    ],
  })!;
  assert.equal(p.npi, '1932026614');
  assert.equal(p.entityType, 2);
  assert.equal(p.name, 'A Renewed You LLC');
  assert.equal(p.address1, '620 S. Main St');
  assert.equal(p.city, 'Buffalo');
  assert.equal(p.postalCode, '82834-2177');
  assert.equal(p.taxonomyCode, '1223G0001X');
  assert.equal(p.taxonomyLabel, 'Dentist, General Practice');
  assert.equal(p.taxonomyGroup, 'Dental Providers');
  assert.equal(p.officialName, 'Brian Cotant');
  assert.equal(p.otherLocations[0].city, 'Sheridan');
  assert.equal(p.enumeratedAt.toISOString().slice(0, 10), '2026-07-02');
});

test('maps a weekly file row, and skips deactivated stubs', () => {
  const row: Record<string, string> = {
    NPI: '1649086729',
    'Entity Type Code': '1',
    'Provider Last Name (Legal Name)': 'LEE',
    'Provider First Name': 'ANN',
    'Provider Credential Text': 'M.D.',
    'Provider First Line Business Practice Location Address': '10715 CHARTER DR STE 130',
    'Provider Business Practice Location Address City Name': 'COLUMBIA',
    'Provider Business Practice Location Address State Name': 'MD',
    'Provider Business Practice Location Address Postal Code': '210444001',
    'Provider Business Practice Location Address Telephone Number': '4105550100',
    'Provider Enumeration Date': '12/09/2026',
    'Last Update Date': '12/09/2026',
    'Healthcare Provider Taxonomy Code_1': '207Q00000X',
    'Healthcare Provider Primary Taxonomy Switch_1': 'Y',
  };
  const p = providerFromCsv(row)!;
  assert.equal(p.name, 'Ann Lee, M.D.');
  assert.equal(p.taxonomyLabel, 'Family Medicine');
  assert.equal(p.taxonomyGroup, 'Allopathic & Osteopathic Physicians');
  assert.equal(p.state, 'MD');
  assert.equal(p.city, 'Columbia');
  assert.equal(p.deactivatedAt, null);
  assert.equal(providerFromCsv({ NPI: '1111111111', 'NPI Deactivation Date': '12/01/2026' }), null);
});

test('taxonomy lookups and specialty filters', () => {
  assert.equal(taxonomy('207RC0000X')?.label, 'Internal Medicine, Cardiovascular Disease');
  const dentists = taxonomyCodesFor({ specialty: 'Dentist' })!;
  assert.ok(dentists.includes('122300000X') && dentists.includes('1223G0001X'));
  assert.equal(taxonomyCodesFor({}), null);
  const physicians = specialtyOptions().find((g) => g.group === 'Allopathic & Osteopathic Physicians')!;
  assert.ok(physicians.specialties.includes('Family Medicine'));
});

test('builds registry queries and refuses state-only searches', () => {
  assert.equal(registryParams({ state: 'CA' }), null);
  const p = registryParams({ specialty: 'Dentist', state: 'CA', postalCode: '941' }, 400)!;
  assert.equal(p.get('taxonomy_description'), 'Dentist');
  assert.equal(p.get('postal_code'), '941*');
  assert.equal(p.get('skip'), '400');
  assert.equal(registryParams({ name: 'Smile', state: 'TX' })!.get('enumeration_type'), 'NPI-2');
  assert.equal(registryParams({ name: 'Smith', entityType: 1 })!.get('last_name'), 'Smith*');
});

test('Census batch geocoder input and output', () => {
  assert.equal(censusCsv([{ npi: '1', address1: '1 "A" St', city: 'Reno', state: 'NV', postalCode: '89501-1234' }]), '"1","1 ""A"" St","Reno","NV","89501"\n');
  const out = parseCensusCsv(
    '"1","1 A ST, RENO, NV, 89501","Match","Exact","1 A ST, RENO, NV, 89501","-119.81,39.52","1","L"\n"2","X","No_Match"\n',
  );
  assert.deepEqual(out.get('1'), { lat: 39.52, lng: -119.81 });
  assert.equal(out.get('2'), null);
});

test('finds weekly files on the CMS downloads page, oldest first', () => {
  const html = `<a href='./NPPES_Data_Dissemination_December_2026_V2.zip'>
    <a href='./NPPES_Data_Dissemination_120726_121326_Weekly_V2.zip'>
    <a href='./NPPES_Data_Dissemination_113026_120626_Weekly_V2.zip'>
    <a href='./NPPES_Data_Dissemination_122925_010426_Weekly_V2.zip'>`;
  assert.deepEqual(weeklyFileNames(html), [
    'NPPES_Data_Dissemination_122925_010426_Weekly_V2.zip',
    'NPPES_Data_Dissemination_113026_120626_Weekly_V2.zip',
    'NPPES_Data_Dissemination_120726_121326_Weekly_V2.zip',
  ]);
});

test('CSV export escapes quotes and spreadsheet formulas', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(-76.84), '-76.84');
  assert.equal(csvCell('-5'), '-5');
  assert.equal(csvCell(new Date('2026-12-09T00:00:00Z')), '2026-12-09');
  assert.equal(toCsv(['a', 'b'], [[1, 'x']]), 'a,b\r\n1,x\r\n');
});
