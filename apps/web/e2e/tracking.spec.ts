/**
 * Phase 5: the oracle tracks a DEMO-OK parcel with the demo courier until it arrives, the buyer
 * follows it on the deal page, and both parties hear of it in their notifications: "Paket sudah
 * sampai" for the buyer, "Dana cair" for the seller once the buyer confirms.
 *
 * A notification link's name starts with its title. The seller's "Paket sudah sampai" body also
 * says "Dana cair", so the names are matched from the start.
 */
import { devices, expect, test } from '@playwright/test';

import { openWallet, publishLink, signIn, snapshot } from './browser';
import { E2E } from './stack';

const TITLE = 'Kamera analog Canon AE-1';

test('the oracle tracks a DEMO-OK parcel until it arrives, and both parties are notified', async ({
  browser,
}) => {
  // The demo courier delivers a minute after the oracle first asks; it asks every 15 seconds.
  test.setTimeout(300_000);
  const seller = await openWallet(browser, E2E.trackingSeller, {
    viewport: { width: 1280, height: 900 },
  });
  const buyer = await openWallet(browser, E2E.trackingBuyer, { ...devices['Pixel 7'] });
  let code = '';

  await test.step('the seller publishes a link and the buyer pays', async () => {
    await seller.goto('/jual');
    await signIn(seller);
    code = await publishLink(seller, {
      title: TITLE,
      description: 'Lensa 50mm f/1.8, light meter hidup, segel cahaya baru diganti.',
      price: '1250000',
    });
    await buyer.goto(`/d/${code}`);
    await signIn(buyer);
    await buyer.getByRole('button', { name: /dari faucet$/ }).click();
    const pay = buyer.getByRole('button', { name: 'Bayar Rp1.250.000' });
    await expect(pay).toBeEnabled();
    await pay.click();
    await expect(buyer.getByRole('heading', { name: 'Dana kamu aman di escrow' })).toBeVisible();
  });

  await test.step('the seller ships with the destination city on the label', async () => {
    await seller.goto(`/d/${code}`);
    await expect(
      seller.getByRole('heading', { name: 'Pembayaran masuk, kirim paketnya' }),
    ).toBeVisible();
    await seller.getByLabel('Kurir').selectOption('sicepat');
    await seller.getByLabel('Nomor resi').fill('DEMO-OK-24680');
    await seller.getByLabel('Kota tujuan').fill('Kota Bandung');
    await snapshot(seller, '01-seller-ship');
    await seller.getByRole('button', { name: 'Tandai sudah dikirim' }).click();
    await expect(seller.getByRole('heading', { name: 'Paket dikirim' })).toBeVisible();
  });

  await test.step('the buyer follows the parcel until it arrives', async () => {
    await expect(buyer.getByText('Kota Bandung', { exact: true })).toBeVisible();
    const history = buyer.getByRole('list', { name: 'Riwayat kurir' });
    await expect(history.getByText('Paket diterima di gerai pengirim')).toBeVisible();
    await snapshot(buyer, '02-buyer-tracking');

    await expect(buyer.getByRole('heading', { name: 'Paket sudah sampai' })).toBeVisible({
      timeout: 150_000,
    });
    await expect(buyer.getByText('Diterima pembeli', { exact: true })).toBeVisible();
    await expect(history.getByRole('listitem')).toHaveCount(4);
    await expect(history.getByRole('listitem').first()).toContainText(
      'Paket diterima oleh penerima',
    );
    await snapshot(buyer, '03-buyer-delivered');
  });

  await test.step('the buyer reads "Paket sudah sampai" in the notifications', async () => {
    const bell = buyer.getByRole('button', { name: /^Notifikasi, \d+ belum dibaca$/ });
    await expect(bell).toBeVisible();
    await bell.click();
    const panel = buyer.getByRole('dialog', { name: 'Notifikasi' });
    const arrived = panel.getByRole('link', { name: /^Paket sudah sampai/ });
    await expect(arrived).toBeVisible();
    await snapshot(buyer, '04-buyer-notifications');
    await arrived.click();
    await expect(panel).toBeHidden();
  });

  await test.step('the buyer confirms, and the seller reads "Dana cair"', async () => {
    await buyer.getByRole('button', { name: 'Barang sesuai', exact: true }).click();
    await buyer.getByRole('button', { name: 'Ya, barang sesuai' }).click();
    await expect(buyer.getByRole('heading', { name: 'Transaksi selesai' })).toBeVisible();

    await seller.getByRole('button', { name: /^Notifikasi/ }).click();
    const panel = seller.getByRole('dialog', { name: 'Notifikasi' });
    await expect(panel.getByRole('link', { name: /^Dana cair/ })).toBeVisible({ timeout: 45_000 });
    await expect(panel.getByRole('link', { name: /^Paket sudah sampai/ })).toBeVisible();
    await snapshot(seller, '05-seller-notifications');

    await panel.getByRole('button', { name: 'Tandai semua dibaca' }).click();
    await expect(seller.getByRole('button', { name: 'Notifikasi', exact: true })).toBeVisible();
  });
});
