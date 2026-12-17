/**
 * Notification texts in Bahasa Indonesia (CLAUDE.md, "Konvensi"). The same title and body go to
 * the in-app list and to email. Amounts arrive as base units of mIDR and are shown as rupiah.
 */
import { formatRupiah, type NotificationTemplate } from '@rekberin/shared';

export type PartyRole = 'buyer' | 'seller';

export interface NotificationContext {
  /** The recipient's side of the deal; null for notices without a deal. */
  role: PartyRole | null;
  deal: { title: string; amount: string } | null;
  params: Readonly<Record<string, string>>;
}

export interface RenderedNotification {
  title: string;
  body: string;
}

/** A payload the template cannot be filled from; retrying will not help. */
export class TemplateError extends Error {
  override name = 'TemplateError';
}

/** Basis points as a percentage with a decimal comma: 7500 → "75", 3333 → "33,33". */
export function formatPercent(bps: string): string {
  if (!/^\d+$/.test(bps) || BigInt(bps) > 10_000n) {
    throw new TemplateError(`Invalid basis points "${bps}"`);
  }
  const value = BigInt(bps);
  const whole = value / 100n;
  const fraction = value % 100n;
  if (fraction === 0n) return String(whole);
  return `${String(whole)},${fraction.toString().padStart(2, '0').replace(/0$/, '')}`;
}

class Filler {
  constructor(
    private readonly template: NotificationTemplate,
    private readonly context: NotificationContext,
  ) {}

  get role(): PartyRole {
    if (this.context.role === null) {
      throw new TemplateError(`${this.template} needs a recipient who is a party to the deal`);
    }
    return this.context.role;
  }

  /** The deal title in quotes. */
  get deal(): string {
    if (this.context.deal === null) throw new TemplateError(`${this.template} needs a deal`);
    return `"${this.context.deal.title}"`;
  }

  get amount(): string {
    if (this.context.deal === null) throw new TemplateError(`${this.template} needs a deal`);
    return formatRupiah(this.context.deal.amount);
  }

  param(name: string): string {
    const value = this.context.params[name];
    if (value === undefined) throw new TemplateError(`${this.template} needs the ${name} param`);
    return value;
  }

  rupiah(name: string): string {
    const value = this.param(name);
    if (!/^\d+$/.test(value)) throw new TemplateError(`${name} must be base units`);
    return formatRupiah(value);
  }

  percent(name: string): string {
    return formatPercent(this.param(name));
  }

  /** The other side's share of a split, in percent. */
  rest(name: string): string {
    const bps = this.param(name);
    if (!/^\d+$/.test(bps) || BigInt(bps) > 10_000n) {
      throw new TemplateError(`Invalid basis points "${bps}"`);
    }
    return formatPercent(String(10_000n - BigInt(bps)));
  }
}

export function renderNotification(
  template: NotificationTemplate,
  context: NotificationContext,
): RenderedNotification {
  const f = new Filler(template, context);
  switch (template) {
    case 'deal.funded':
      return f.role === 'seller'
        ? {
            title: 'Pembayaran masuk rekber',
            body: `Pembeli sudah membayar ${f.amount} untuk ${f.deal}. Dananya aman di rekber. Kirim barangnya dan masukkan nomor resi sebelum jendela kirim habis.`,
          }
        : {
            title: 'Pembayaran tercatat',
            body: `Pembayaran ${f.amount} untuk ${f.deal} sudah dikunci di rekber. Dana baru diteruskan ke penjual setelah barangnya kamu terima.`,
          };
    case 'deal.shipped':
      return {
        title: 'Barang sudah dikirim',
        body: `Penjual sudah mengirim ${f.deal}. Resinya kami pantau, dan kamu akan dikabari begitu paketnya sampai.`,
      };
    case 'deal.delivered':
      return f.role === 'buyer'
        ? {
            title: 'Paket sudah sampai',
            body: `Kurir mencatat ${f.deal} sudah sampai. Periksa barangnya. Kalau sesuai, tekan "Barang sesuai". Kalau ada masalah, buka sengketa sebelum jendela pemeriksaan habis; setelah itu dana otomatis diteruskan ke penjual.`,
          }
        : {
            title: 'Paket sudah sampai',
            body: `Kurir mencatat ${f.deal} sudah sampai di pembeli. Dana cair begitu pembeli mengonfirmasi atau jendela pemeriksaan habis.`,
          };
    case 'deal.disputed':
      return {
        title: 'Sengketa dibuka',
        body: `Ada sengketa untuk ${f.deal}. Unggah bukti kamu sebelum jendela bukti habis. Wasit memutus berdasarkan bukti dari kedua pihak.`,
      };
    case 'deal.ruled':
      return {
        title: 'Wasit sudah memutus',
        body: `Putusan Wasit untuk ${f.deal}: ${f.percent('buyerBps')}% untuk pembeli dan ${f.rest('buyerBps')}% untuk penjual. Kalau tidak setuju, ajukan banding sebelum jendela banding habis.`,
      };
    case 'deal.panel_review':
      return {
        title: 'Sengketa ditinjau panel',
        body: `Sengketa ${f.deal} sekarang ditinjau panel. Putusan panel bersifat final.`,
      };
    case 'deal.released':
      return f.role === 'seller'
        ? {
            title: 'Dana cair',
            body: `${f.rupiah('sellerAmount')} dari ${f.deal} sudah masuk saldo kamu, setelah fee ${f.rupiah('fee')}. Tarik kapan saja dari halaman saldo.`,
          }
        : {
            title: 'Transaksi selesai',
            body: `Dana untuk ${f.deal} sudah diteruskan ke penjual. Terima kasih sudah memakai Rekberin.`,
          };
    case 'deal.refunded':
      return f.role === 'buyer'
        ? {
            title: 'Dana dikembalikan',
            body: `${f.rupiah('buyerAmount')} dari ${f.deal} sudah kembali ke saldo kamu. Tarik kapan saja dari halaman saldo.`,
          }
        : {
            title: 'Dana dikembalikan ke pembeli',
            body: `Transaksi ${f.deal} berakhir, dan ${f.rupiah('buyerAmount')} dikembalikan ke pembeli.`,
          };
    case 'deal.resolved': {
      const share = f.role === 'buyer' ? f.rupiah('buyerAmount') : f.rupiah('sellerAmount');
      return {
        title: 'Sengketa selesai',
        body: `Sengketa ${f.deal} selesai: ${f.percent('buyerBps')}% untuk pembeli dan ${f.rest('buyerBps')}% untuk penjual. Bagian kamu, ${share}, sudah masuk saldo dan bisa ditarik dari halaman saldo.`,
      };
    }
    case 'deal.ship_window_passed':
      return f.role === 'buyer'
        ? {
            title: 'Penjual belum mengirim',
            body: `Jendela kirim untuk ${f.deal} sudah habis, tetapi barangnya belum dikirim. Kamu bisa membatalkan transaksi untuk menarik kembali ${f.amount}.`,
          }
        : {
            title: 'Jendela kirim habis',
            body: `Jendela kirim untuk ${f.deal} sudah habis. Pembeli sekarang bisa membatalkan transaksi dan menarik kembali dananya.`,
          };
    case 'funds.withdrawn':
      return {
        title: 'Penarikan berhasil',
        body: `${f.rupiah('amount')} sudah ditarik dari saldo Rekberin ke wallet kamu.`,
      };
  }
}
