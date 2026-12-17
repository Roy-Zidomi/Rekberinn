import { NOTIFICATION_TEMPLATES } from '@rekberin/shared';
import { describe, expect, it } from 'vitest';

import {
  formatPercent,
  renderNotification,
  TemplateError,
  type NotificationContext,
  type PartyRole,
} from './templates.js';

const PARAMS = {
  buyerBps: '7500',
  buyerAmount: '7500000',
  sellerAmount: '2475000',
  fee: '25000',
  amount: '1050000',
  token: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
};

function context(role: PartyRole | null, params: Record<string, string> = PARAMS) {
  return {
    role,
    deal: { title: 'Kamera mirrorless', amount: '10000000' },
    params,
  } satisfies NotificationContext;
}

describe('renderNotification', () => {
  it.each(
    NOTIFICATION_TEMPLATES.flatMap(
      (template) =>
        [
          [template, 'buyer'],
          [template, 'seller'],
        ] as const,
    ),
  )('fills %s for the %s', (template, role) => {
    const { title, body } = renderNotification(template, context(role));

    expect(title.length).toBeGreaterThan(0);
    expect(title.length).toBeLessThanOrEqual(40);
    expect(body).not.toMatch(/undefined|NaN|null|\{|\}/);
  });

  it('speaks to each side of a funded deal', () => {
    expect(renderNotification('deal.funded', context('seller'))).toEqual({
      title: 'Pembayaran masuk rekber',
      body: 'Pembeli sudah membayar Rp100.000 untuk "Kamera mirrorless". Dananya aman di rekber. Kirim barangnya dan masukkan nomor resi sebelum jendela kirim habis.',
    });
    expect(renderNotification('deal.funded', context('buyer')).title).toBe('Pembayaran tercatat');
  });

  it('shows shares and amounts in rupiah', () => {
    expect(renderNotification('deal.ruled', context('buyer')).body).toContain(
      '75% untuk pembeli dan 25% untuk penjual',
    );
    expect(renderNotification('deal.resolved', context('seller')).body).toContain(
      'Bagian kamu, Rp24.750, sudah masuk saldo',
    );
    expect(renderNotification('deal.released', context('seller')).body).toContain(
      'Rp24.750 dari "Kamera mirrorless" sudah masuk saldo kamu, setelah fee Rp250.',
    );
  });

  it('renders a withdrawal without a deal', () => {
    expect(
      renderNotification('funds.withdrawn', { role: null, deal: null, params: PARAMS }),
    ).toEqual({
      title: 'Penarikan berhasil',
      body: 'Rp10.500 sudah ditarik dari saldo Rekberin ke wallet kamu.',
    });
  });

  it('refuses payloads it cannot fill', () => {
    expect(() => renderNotification('deal.ruled', context('buyer', {}))).toThrow(TemplateError);
    expect(() => renderNotification('deal.funded', context(null))).toThrow(TemplateError);
    expect(() =>
      renderNotification('deal.shipped', { role: 'buyer', deal: null, params: {} }),
    ).toThrow(TemplateError);
    expect(() =>
      renderNotification('deal.released', context('seller', { ...PARAMS, fee: '2,5' })),
    ).toThrow(TemplateError);
  });
});

describe('formatPercent', () => {
  it.each([
    ['0', '0'],
    ['2500', '25'],
    ['3330', '33,3'],
    ['3333', '33,33'],
    ['5', '0,05'],
    ['10000', '100'],
  ])('shows %s bps as %s%%', (bps, expected) => {
    expect(formatPercent(bps)).toBe(expected);
  });

  it.each(['10001', '-1', '12.5', ''])('refuses %j', (bps) => {
    expect(() => formatPercent(bps)).toThrow(TemplateError);
  });
});
