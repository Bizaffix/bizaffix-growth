import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, detectStack } from './stack';

const names = (items: { name: string }[]) => items.map((i) => i.name).sort();

test('detects a WordPress + Elementor site with versions, hosting and analytics', () => {
  const html = `<html><head>
    <meta name="generator" content="WordPress 6.4.2">
    <meta name="generator" content="Elementor 3.18.0; features: e_dom_optimization">
    <link rel="stylesheet" href="https://acme.test/wp-content/themes/hello/style.css">
    <link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">
    <script src="https://acme.test/wp-includes/js/jquery/jquery.min.js?ver=3.4.1"></script>
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC123"></script>
  </head><body><div class="elementor-section"></div><a href="https://wa.me/971500000000">WhatsApp</a></body></html>`;
  const stack = detectStack(html, { server: 'cloudflare', 'cf-ray': '8abc', 'x-powered-by': 'PHP/8.1.27' });

  assert.deepEqual(names(stack), ['Cloudflare', 'Elementor', 'Google Analytics', 'Google Fonts', 'PHP', 'WhatsApp chat button', 'WordPress', 'jQuery']);
  assert.equal(stack.find((t) => t.name === 'WordPress')?.version, '6.4.2');
  assert.equal(stack.find((t) => t.name === 'Elementor')?.version, '3.18.0');
  assert.equal(stack.find((t) => t.name === 'jQuery')?.version, '3.4.1');
  assert.equal(stack.find((t) => t.name === 'PHP')?.version, '8.1.27');
  // What the site is built on comes first.
  assert.equal(stack[0].name, 'WordPress');
});

test('detects Next.js on Vercel and implies React', () => {
  const html = '<html><body><div id="__next"></div><script src="/_next/static/chunks/main.js"></script></body></html>';
  const stack = detectStack(html, { server: 'Vercel', 'x-vercel-id': 'fra1::abc' });
  assert.deepEqual(names(stack), ['Next.js', 'React', 'Vercel']);
  assert.equal(stack.find((t) => t.name === 'React')?.evidence, 'used by Next.js');
});

test('detects Shopify, cookies and web servers', () => {
  const stack = detectStack('<script src="https://cdn.shopify.com/s/files/theme.js"></script>', {
    server: 'nginx/1.18.0',
    'set-cookie': 'PHPSESSID=abc; path=/, other=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT',
  });
  assert.deepEqual(names(stack), ['Nginx', 'PHP', 'Shopify']);
  assert.equal(stack.find((t) => t.name === 'Nginx')?.version, '1.18.0');
});

test('plain HTML site detects nothing', () => {
  assert.deepEqual(detectStack('<html><body><h1>Hello</h1></body></html>', {}), []);
});

test('compareVersions', () => {
  assert.ok(compareVersions('3.4.1', '3.5.0') < 0);
  assert.ok(compareVersions('3.10', '3.5.0') > 0);
  assert.equal(compareVersions('3.5', '3.5.0'), 0);
});
