/**
 * Browser helpers shared by the e2e tests: a page whose test wallet signs as an Anvil account,
 * signing in through the wallet gate, publishing a link and screenshots kept with the results.
 */
import {
  expect,
  test,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test';

import { TEST_WALLET_STORAGE_KEY } from '../src/lib/test-wallet';
import { samplePhoto } from './photo';
import { E2E } from './stack';

/** A page whose test wallet signs as `account`, one of Anvil's unlocked accounts. */
export async function openWallet(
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
export async function signIn(page: Page): Promise<void> {
  const main = page.getByRole('main');
  const connect = main.getByRole('button', { name: 'Wallet uji (Anvil)' });
  const signInButton = main.getByRole('button', { name: 'Masuk', exact: true });
  await expect(connect.or(signInButton)).toBeVisible();
  if (await connect.isVisible()) await connect.click();
  await signInButton.click();
  await expect(main.getByRole('heading', { name: 'Masuk dengan wallet' })).toBeHidden();
}

/** Fills the form of /jual for a signed-in seller, publishes the link and returns its code. */
export async function publishLink(
  page: Page,
  deal: { title: string; description: string; price: string },
): Promise<string> {
  await page.locator('#photos').setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: samplePhoto(),
  });
  await page.getByLabel('Judul').fill(deal.title);
  await page.getByLabel('Deskripsi').fill(deal.description);
  await page.getByLabel('Harga').fill(deal.price);
  await page.getByRole('button', { name: 'Terbitkan tautan' }).click();
  await page.waitForURL(/\/d\/[^/]+\/bagikan$/);
  return new URL(page.url()).pathname.split('/')[2] ?? '';
}

/** A full-page screenshot, saved with the results of the running test. */
export async function snapshot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
}
