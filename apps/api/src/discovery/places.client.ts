import { Injectable, ServiceUnavailableException } from '@nestjs/common';

/** Minimal Google Places API (New) Text Search client. Docs: developers.google.com/maps/documentation/places/web-service/text-search */

export interface PlaceResult {
  placeId: string;
  name: string;
  address: string | null;
  website: string | null;
  /**
   * True when the source simply has no website on record (OpenStreetMap is volunteer-mapped and
   * most entries lack one), so a missing website must not be read as "this business has no website".
   */
  websiteUnknown?: boolean;
  phone: string | null;
  rating: number | null;
  reviewCount: number | null;
  category: string | null;
  types: string[];
  city: string | null;
  country: string | null;
  businessStatus: string | null;
  mapsUrl: string | null;
}

const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.addressComponents',
  'places.websiteUri',
  'places.internationalPhoneNumber',
  'places.rating',
  'places.userRatingCount',
  'places.primaryTypeDisplayName',
  'places.types',
  'places.businessStatus',
  'places.googleMapsUri',
  'nextPageToken',
].join(',');

@Injectable()
export class PlacesClient {
  get configured() {
    return !!process.env.GOOGLE_PLACES_API_KEY;
  }

  /** Returns up to `max` places (Google caps text search at 60 results / 3 pages). */
  async searchText(textQuery: string, max = 60): Promise<PlaceResult[]> {
    const key = process.env.GOOGLE_PLACES_API_KEY;
    if (!key) throw new ServiceUnavailableException('GOOGLE_PLACES_API_KEY is not configured');

    const out: PlaceResult[] = [];
    let pageToken: string | undefined;
    do {
      const res = await fetch(`${process.env.GOOGLE_PLACES_API_BASE ?? 'https://places.googleapis.com'}/v1/places:searchText`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELD_MASK },
        body: JSON.stringify({ textQuery, pageSize: 20, ...(pageToken && { pageToken }) }),
        signal: AbortSignal.timeout(20_000),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new ServiceUnavailableException(`Google Places error ${res.status}: ${json?.error?.message ?? 'unknown'}`);
      out.push(...(json.places ?? []).map(mapPlace));
      pageToken = json.nextPageToken;
    } while (pageToken && out.length < max);
    return out.slice(0, max);
  }
}

export function mapPlace(p: any): PlaceResult {
  const comp = (type: string) =>
    (p.addressComponents ?? []).find((c: any) => c.types?.includes(type))?.longText ?? null;
  return {
    placeId: p.id,
    name: p.displayName?.text ?? 'Unknown',
    address: p.formattedAddress ?? null,
    website: p.websiteUri ?? null,
    phone: p.internationalPhoneNumber ?? null,
    rating: p.rating ?? null,
    reviewCount: p.userRatingCount ?? null,
    category: p.primaryTypeDisplayName?.text ?? null,
    types: p.types ?? [],
    city: comp('locality') ?? comp('postal_town') ?? comp('administrative_area_level_2'),
    country: comp('country'),
    businessStatus: p.businessStatus ?? null,
    mapsUrl: p.googleMapsUri ?? null,
  };
}
