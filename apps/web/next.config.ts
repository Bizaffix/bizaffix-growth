import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@bizaffix/shared'],
  // Self-contained server bundle for Docker; tracing from the monorepo root picks up workspace packages.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../../'),
  // The push service worker must never be cached, so updates reach browsers right away.
  async headers() {
    return [
      {
        source: '/sw.js',
        headers: [
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
