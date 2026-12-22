// Downloads the free DB-IP "IP to City Lite" database (CC BY 4.0, https://db-ip.com) used to turn a
// visitor's IP address into an approximate country and city.
//   node scripts/fetch-geoip.mjs [target file]      then set GEOIP_DB_PATH to that file
// A failed download is not fatal: the API runs without it and leaves country and city empty.
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

const target = process.argv[2] ?? 'geoip/dbip-city-lite.mmdb';
const month = (back) => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - back);
  return d.toISOString().slice(0, 7);
};

mkdirSync(dirname(target), { recursive: true });
for (const m of [month(0), month(1)]) {
  const url = `https://download.db-ip.com/free/dbip-city-lite-${m}.mmdb.gz`;
  try {
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createGunzip(), createWriteStream(target));
    console.log(`GeoIP database ${m} saved to ${target}`);
    process.exit(0);
  } catch (e) {
    console.warn(`Could not download ${url}: ${e.message}`);
  }
}
console.warn('No GeoIP database downloaded: visitor country and city will be empty.');
