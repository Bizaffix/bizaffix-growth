import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Bizaffix AI Growth Platform',
  description: 'Lead intelligence, website audits and AI-powered sales pipeline',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
