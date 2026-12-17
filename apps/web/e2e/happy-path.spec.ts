/**
 * Gate G2: the happy path in demo mode, with a seller on a desktop browser and a buyer on a phone,
 * each signing with an unlocked Anvil account through the test wallet.
 */
import { mockIdrAbi, rekberinEscrowAbi } from '@rekberin/shared';
import {
  devices,
  expect,
  test,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test';
import { createPublicClient, http } from 'viem';
import { anvil } from 'viem/chains';

import { TEST_WALLET_STORAGE_KEY } from '../src/lib/test-wallet';
import { samplePhoto } from './photo';
import { E2E } from './stack';

const TITLE = 'iPhone 13 128GB, baterai 89%';

async function openWallet(
  browser: Browser,
  account: string,
  options: BrowserContextOptions,
): Promise<Page> {
  const context = await browser.newContext({ ...options, baseURL: E2E.webOrigin });
  await context.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    { key: TEST_WALLET_STORAGE_KEY, value: account },
  );
  return context.newPage();
}

/** Signs in through the wallet gate of the page; the test wallet usually connects on its own. */
async function signIn(page: Page): Promise<void> {
  const main = page.getByRole('main');
  const connect = main.getByRole('button', { name: 'Wallet uji (Anvil)' });
  const signInButton = main.getByRole('button', { name: 'Masuk', exact: true });
  await expect(connect.or(signInButton)).toBeVisible();
  if (await connect.isVisible()) await connect.click();
  await signInButton.click();
  await expect(main.getByRole('heading', { name: 'Masuk dengan wallet' })).toBeHidden();
}

async function snapshot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
}

test('a deal goes from a shared link to a withdrawal', async ({ browser }) => {
  const seller = await openWallet(browser, E2E.seller, { viewport: { width: 1280, height: 900 } });
  const buyer = await openWallet(browser, E2E.buyer, { ...devices['Pixel 7'] });
  let code = '';

  await test.step('the seller creates and signs a link', async () => {
    await seller.goto('/jual');
    await signIn(seller);
    await seller.locator('#photos').setInputFiles({
      name: 'iphone-13.png',
      mimeType: 'image/png',
      buffer: samplePhoto(),
    });
    await seller.getByLabel('Judul').fill(TITLE);
    await seller
      .getByLabel('Deskripsi')
      .fill('Mulus, lengkap dengan dus dan kabel. Face ID dan kamera normal, tidak pernah servis.');
    await seller.getByLabel('Harga').fill('6500000');
    await expect(seller.getByLabel('Harga')).toHaveValue('6.500.000');
    await expect(seller.getByText('Rp6.435.000', { exact: true })).toBeVisible();
    await snapshot(seller, '01-seller-form');

    await seller.getByRole('button', { name: 'Terbitkan tautan' }).click();
    await seller.waitForURL(/\/d\/[^/]+\/bagikan$/);
    code = new URL(seller.url()).pathname.split('/')[2] ?? '';
    await expect(seller.getByRole('heading', { name: 'Tautan siap dibagikan' })).toBeVisible();
    await expect(seller.getByText(`${E2E.webOrigin}/d/${code}`)).toBeVisible();
    await snapshot(seller, '02-seller-share');
  });

  await test.step('the buyer takes test mIDR from the faucet and pays', async () => {
    await buyer.goto(`/d/${code}`);
    await expect(buyer.getByRole('heading', { name: TITLE })).toBeVisible();
    await signIn(buyer);
    await expect(buyer.getByRole('heading', { name: 'Bayar ke escrow' })).toBeVisible();
    await buyer.getByRole('button', { name: /dari faucet$/ }).click();
    const pay = buyer.getByRole('button', { name: 'Bayar Rp6.500.000' });
    await expect(pay).toBeEnabled();
    await snapshot(buyer, '03-buyer-pay');
    await pay.click();
    await expect(buyer.getByRole('heading', { name: 'Dana kamu aman di escrow' })).toBeVisible();
    // US-02: the deal reads "Dana diamankan" within 30 seconds of the confirmed payment.
    await expect(buyer.getByText('Dana diamankan', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await snapshot(buyer, '04-buyer-funded');
  });

  await test.step('the seller enters the resi and marks the parcel shipped', async () => {
    await seller.goto(`/d/${code}`);
    await expect(
      seller.getByRole('heading', { name: 'Pembayaran masuk, kirim paketnya' }),
    ).toBeVisible();
    await seller.getByLabel('Kurir').selectOption('jne');
    await seller.getByLabel('Nomor resi').fill('DEMO-OK-12345');
    await snapshot(seller, '05-seller-ship');
    await seller.getByRole('button', { name: 'Tandai sudah dikirim' }).click();
    await expect(seller.getByRole('heading', { name: 'Paket dikirim' })).toBeVisible();
    // US-03: the deal reads "Dikirim" and shows the seller the courier and the resi.
    await expect(seller.getByText('Dikirim', { exact: true })).toBeVisible();
    await expect(seller.getByText('JNE · DEMO-OK-12345').first()).toBeVisible();
  });

  await test.step('the buyer confirms the goods and the escrow releases', async () => {
    await expect(buyer.getByRole('heading', { name: 'Paket dalam perjalanan' })).toBeVisible();
    await buyer.getByRole('button', { name: 'Barang sesuai', exact: true }).click();
    await expect(buyer.getByText('Penjual menerima Rp6.435.000 setelah biaya.')).toBeVisible();
    await snapshot(buyer, '06-buyer-confirm');
    await buyer.getByRole('button', { name: 'Ya, barang sesuai' }).click();
    await expect(buyer.getByRole('heading', { name: 'Transaksi selesai' })).toBeVisible();
    await snapshot(buyer, '07-buyer-released');
  });

  await test.step('the seller withdraws the proceeds', async () => {
    await seller.goto('/saldo');
    await expect(seller.getByText('Rp6.435.000', { exact: true })).toBeVisible();
    await snapshot(seller, '08-seller-balance');
    await seller.getByRole('button', { name: 'Tarik ke wallet' }).click();
    await expect(seller.getByText('Rp6.435.000 sudah masuk ke wallet kamu.')).toBeVisible();
    await snapshot(seller, '09-seller-withdrawn');

    const chain = createPublicClient({ chain: anvil, transport: http(E2E.rpcUrl) });
    const [claimable, wallet] = await Promise.all([
      chain.readContract({
        address: E2E.escrow,
        abi: rekberinEscrowAbi,
        functionName: 'claimable',
        args: [E2E.midr, E2E.seller],
      }),
      chain.readContract({
        address: E2E.midr,
        abi: mockIdrAbi,
        functionName: 'balanceOf',
        args: [E2E.seller],
      }),
    ]);
    expect(claimable).toBe(0n);
    expect(wallet).toBe(643_500_000n);
  });

  await test.step('the API and the dashboard catch up with the chain', async () => {
    await expect
      .poll(async () => {
        const response = await fetch(`${E2E.apiOrigin}/d/${code}`);
        return ((await response.json()) as { status: string }).status;
      })
      .toBe('released');
    await seller.goto('/transaksi');
    const row = seller.getByRole('link', { name: TITLE });
    await expect(row).toContainText('Selesai');
    await snapshot(seller, '10-seller-dashboard');
  });
});
