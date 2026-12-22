'use client';

import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface MapPoint {
  npi: string;
  name: string;
  entityType: number;
  taxonomyLabel: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  phone: string | null;
  enumeratedAt: string;
  latitude: number;
  longitude: number;
  leadId: string | null;
  inCrm: boolean;
}

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const US_BOUNDS = L.latLngBounds([24.4, -125], [49.4, -66.9]);

const esc = (s: string | null | undefined) =>
  (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function popup(p: MapPoint) {
  const address = [p.address1, p.city, [p.state, p.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return `<div style="min-width:200px">
    <strong>${esc(p.name)}</strong><br/>
    <span style="color:#475569">${esc(p.taxonomyLabel ?? 'No specialty listed')}</span><br/>
    ${esc(address)}<br/>
    ${p.phone ? `${esc(p.phone)}<br/>` : ''}
    <span style="color:#64748b">NPI ${esc(p.npi)} · registered ${esc(p.enumeratedAt.slice(0, 10))}</span><br/>
    ${p.leadId ? `<a href="/leads/${esc(p.leadId)}">Open lead →</a>` : p.inCrm ? 'In CRM' : ''}
  </div>`;
}

/** OpenStreetMap map of providers: blue = individuals, purple = organizations, green = already in the CRM. */
export default function ProviderMap({ points }: { points: MapPoint[] }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!el.current || map.current) return;
    map.current = L.map(el.current, { worldCopyJump: true }).fitBounds(US_BOUNDS);
    L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
    }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    return () => {
      map.current?.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    if (!map.current || !layer.current) return;
    layer.current.clearLayers();
    for (const p of points) {
      const color = p.inCrm ? '#059669' : p.entityType === 2 ? '#7c3aed' : '#2563eb';
      L.circleMarker([p.latitude, p.longitude], { radius: 6, color: '#fff', weight: 1, fillColor: color, fillOpacity: 0.85 })
        .bindPopup(popup(p))
        .addTo(layer.current);
    }
    if (points.length) {
      const bounds = L.latLngBounds(points.map((p) => [p.latitude, p.longitude] as [number, number]));
      map.current.fitBounds(bounds.pad(0.1), { maxZoom: 12 });
    } else {
      map.current.fitBounds(US_BOUNDS);
    }
  }, [points]);

  return <div ref={el} className="h-[560px] w-full rounded-b-xl" role="region" aria-label="Map of providers" />;
}
