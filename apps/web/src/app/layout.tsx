import type { Metadata, Viewport } from 'next';

import { Providers } from '@/components/providers';
import { SiteFooter, SiteHeader } from '@/components/site-header';
import { site } from '@/lib/site';

import { mono, sans } from './fonts';

import './globals.css';

export const metadata: Metadata = {
  title: { default: `${site.name}: rekber dengan smart contract`, template: `%s · ${site.name}` },
  description: site.description,
};

export const viewport: Viewport = {
  themeColor: '#f6f4f0',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang={site.locale} className={`${sans.variable} ${mono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <Providers>
          <SiteHeader />
          <main className="flex flex-1 flex-col">{children}</main>
          <SiteFooter />
        </Providers>
      </body>
    </html>
  );
}
