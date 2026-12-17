/**
 * Money going back to the buyer (US-07, US-08): the seller refunds one paid deal, and the buyer
 * cancels another that was not shipped in time. Both refunds are withdrawn together, in full.
 */
import { mockIdrAbi, rekberinEscrowAbi } from '@rekberin/shared';
import { devices, expect, test, type Page } from '@playwright/test';
import { createTestClient, http, publicActions, type Hex } from 'viem';
import { anvil } from 'viem/chains';

import { openWallet, publishLink, signIn, snapshot } from './browser';
import { E2E } from './stack';

/** The e2e stack's own Anvil, so moving its clock touches no other chain. */
const chain = createTestClient({ chain: anvil, mode: 'anvil', transport: http(E2E.rpcUrl) }).extend(
  publicActions,
);

async function publicDeal(code: string): Promise<{ status: string; onchainDealId: Hex }> {
  const response = await fetch(`${E2E.apiOrigin}/d/${code}`);
  return (await response.json()) as { status: string; onchainDealId: Hex };
}

/** Moves the chain clock one second past the ship window of a funded deal. */
async function passShipWindow(code: string): Promise<void> {
  const { onchainDealId } = await publicDeal(code);
  const deal = await chain.readContract({
    address: E2E.escrow,
    abi: rekberinEscrowAbi,
    functionName: 'getDeal',
    args: [onchainDealId],
  });
  const { timestamp } = await chain.getBlock();
  const wait = deal.fundedAt + BigInt(deal.shipWindow) - timestamp + 1n;
  if (wait > 0n) await chain.increaseTime({ seconds: Number(wait) });
  await chain.mine({ blocks: 1 });
}

/** Pays the deal open on the page, approving first when the allowance is short. */
async function pay(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: 'Bayar Rp1.500.000' });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByRole('heading', { name: 'Dana kamu aman di escrow' })).toBeVisible();
}

test('a refund and a cancelled deal both return the money to the buyer', async ({ browser }) => {
  const seller = await openWallet(browser, E2E.refundSeller, {
    viewport: { width: 1280, height: 900 },
  });
  const buyer = await openWallet(browser, E2E.refundBuyer, { ...devices['Pixel 7'] });
  let refundCode = '';
  let cancelCode = '';

  await test.step('the seller publishes two links', async () => {
    await seller.goto('/jual');
    await signIn(seller);
    refundCode = await publishLink(seller, {
      title: 'Kamera mirrorless bekas, shutter 4.000',
      description: 'Lengkap dengan baterai cadangan, charger, dan tas.',
      price: '1500000',
    });
    await seller.goto('/jual');
    cancelCode = await publishLink(seller, {
      title: 'Lensa 50mm f/1.8',
      description: 'Kaca bersih tanpa jamur, tutup depan dan belakang ada.',
      price: '1500000',
    });
  });

  await test.step('the buyer pays for both', async () => {
    await buyer.goto(`/d/${refundCode}`);
    await signIn(buyer);
    await buyer.getByRole('button', { name: /dari faucet$/ }).click();
    await pay(buyer);
    await buyer.goto(`/d/${cancelCode}`);
    await pay(buyer);
  });

  await test.step('the seller refunds the first deal of their own accord', async () => {
    await seller.goto(`/d/${refundCode}`);
    await expect(
      seller.getByRole('heading', { name: 'Pembayaran masuk, kirim paketnya' }),
    ).toBeVisible();
    await seller.getByRole('button', { name: 'Kembalikan dana ke pembeli', exact: true }).click();
    await expect(seller.getByText('Pembeli menerima Rp1.500.000 utuh, tanpa biaya.')).toBeVisible();
    await snapshot(seller, '01-seller-refund');
    await seller.getByRole('button', { name: 'Ya, kembalikan' }).click();
    await expect(
      seller.getByRole('heading', { name: 'Dana dikembalikan ke pembeli' }),
    ).toBeVisible();
  });

  await test.step('the ship window passes and the buyer cancels the second deal', async () => {
    await passShipWindow(cancelCode);
    await buyer.goto(`/d/${cancelCode}`);
    await expect(buyer.getByRole('heading', { name: 'Penjual belum mengirim' })).toBeVisible();
    await buyer.getByRole('button', { name: 'Batalkan transaksi', exact: true }).click();
    await snapshot(buyer, '02-buyer-cancel');
    await buyer.getByRole('button', { name: 'Ya, batalkan' }).click();
    await expect(
      buyer.getByRole('heading', { name: 'Dana dikembalikan', exact: true }),
    ).toBeVisible();
  });

  await test.step('the buyer withdraws both refunds at once', async () => {
    await buyer.goto('/saldo');
    await expect(buyer.getByText('Rp3.000.000', { exact: true })).toBeVisible();
    await snapshot(buyer, '03-buyer-balance');
    await buyer.getByRole('button', { name: 'Tarik ke wallet' }).click();
    await expect(buyer.getByText('Rp3.000.000 sudah masuk ke wallet kamu.')).toBeVisible();

    const [claimable, wallet] = await Promise.all([
      chain.readContract({
        address: E2E.escrow,
        abi: rekberinEscrowAbi,
        functionName: 'claimable',
        args: [E2E.midr, E2E.refundBuyer],
      }),
      chain.readContract({
        address: E2E.midr,
        abi: mockIdrAbi,
        functionName: 'balanceOf',
        args: [E2E.refundBuyer],
      }),
    ]);
    expect(claimable).toBe(0n);
    // The faucet's Rp10.000.000, with both payments back in full and no fee taken.
    expect(wallet).toBe(1_000_000_000n);
  });

  await test.step('the API records both deals as refunded', async () => {
    await expect.poll(async () => (await publicDeal(refundCode)).status).toBe('refunded');
    await expect.poll(async () => (await publicDeal(cancelCode)).status).toBe('refunded');
  });
});
