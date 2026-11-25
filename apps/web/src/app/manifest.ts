import type { MetadataRoute } from 'next';

/** Lets the app be installed (Add to Home Screen), which iPhones require before they allow push notifications. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Bizaffix AI Growth Platform',
    short_name: 'Bizaffix',
    description: 'Lead generation, outreach and pipeline for Bizaffix',
    start_url: '/dashboard',
    display: 'standalone',
    background_color: '#0f172a',
    theme_color: '#4f46e5',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
}
