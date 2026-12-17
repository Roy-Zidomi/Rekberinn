/**
 * One Indonesian sentence for any error the app shows: API error codes, wallet refusals and
 * escrow reverts (IRekberinEscrow custom errors).
 */
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from 'viem';

import { ApiError } from './api';

const API_MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: 'Sesi kamu sudah berakhir. Masuk lagi dengan wallet.',
  CSRF_FAILED: 'Sesi kamu sudah berakhir. Masuk lagi dengan wallet.',
  SIWE_MESSAGE_REJECTED: 'Pesan masuk tidak cocok dengan situs atau jaringan ini.',
  SIWE_NONCE_INVALID: 'Permintaan masuk sudah kedaluwarsa. Coba lagi.',
  SIWE_SIGNATURE_INVALID: 'Tanda tangan tidak cocok dengan wallet.',
  ACCOUNT_DELETED: 'Akun ini sudah dihapus.',
  DEAL_NOT_FOUND: 'Transaksi tidak ditemukan.',
  DEAL_ROLE_REQUIRED: 'Kamu tidak punya akses ke tindakan ini.',
  DEAL_NOT_DRAFT: 'Penawaran ini sudah ditandatangani atau ditutup.',
  DEAL_CHANGED: 'Transaksi berubah saat ditandatangani. Coba tanda tangani lagi.',
  OFFER_EXPIRED: 'Penawaran sudah kedaluwarsa.',
  OFFER_SIGNATURE_INVALID: 'Tanda tangan penawaran tidak berasal dari wallet penjual.',
  PHOTOS_NOT_UPLOADED: 'Ada foto yang belum selesai diunggah.',
  PHOTO_LIMIT_REACHED: 'Maksimal 10 foto per transaksi.',
  DEAL_NOT_FUNDED: 'Resi hanya bisa diisi setelah dibayar dan sebelum dikirim.',
  TRACKING_ALREADY_USED: 'Nomor resi ini sudah dipakai transaksi lain.',
  VALIDATION_FAILED: 'Ada isian yang belum sesuai. Periksa lagi.',
  PAYLOAD_TOO_LARGE: 'Ukuran data terlalu besar.',
  TOO_MANY_REQUESTS: 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.',
};

const REVERT_MESSAGES: Record<string, string> = {
  InvalidState: 'Status transaksi sudah berubah. Muat ulang halaman ini.',
  NotBuyer: 'Hanya pembeli yang bisa melakukan ini.',
  NotSeller: 'Hanya penjual yang bisa melakukan ini.',
  NotParty: 'Hanya pembeli atau penjual yang bisa melakukan ini.',
  TooEarly: 'Belum waktunya. Jendela waktunya belum habis.',
  TooLate: 'Jendela waktunya sudah lewat.',
  OfferExpired: 'Penawaran sudah kedaluwarsa.',
  OfferNotForCaller: 'Penawaran ini hanya untuk wallet tertentu.',
  SelfDeal: 'Penjual tidak bisa membayar penawarannya sendiri.',
  DealAlreadyExists: 'Penawaran ini sudah dibayar.',
  InvalidSignature: 'Tanda tangan penjual tidak valid.',
  TokenNotAllowed: 'Token ini tidak diterima escrow.',
  InvalidAmount: 'Nominal tidak valid.',
  InvalidWindow: 'Jendela waktu tidak valid.',
  TrackingAlreadyUsed: 'Nomor resi ini sudah dipakai transaksi lain.',
  NothingToWithdraw: 'Belum ada saldo yang bisa ditarik.',
  EnforcedPause: 'Pembayaran baru sedang dihentikan sementara.',
  FaucetCooldown: 'Faucet hanya bisa dipakai sekali sehari per wallet.',
  ERC20InsufficientBalance: 'Saldo mIDR kamu tidak cukup.',
  ERC20InsufficientAllowance: 'Izin mIDR untuk escrow belum cukup.',
};

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return API_MESSAGES[error.code] ?? 'Server sedang bermasalah. Coba lagi sebentar lagi.';
  }
  if (error instanceof BaseError) {
    if (error.walk((cause) => cause instanceof UserRejectedRequestError) !== null) {
      return 'Permintaan dibatalkan di wallet.';
    }
    const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name !== undefined && name in REVERT_MESSAGES) return REVERT_MESSAGES[name] ?? name;
      return 'Transaksi ditolak kontrak.';
    }
    return 'Wallet atau jaringan sedang bermasalah. Coba lagi.';
  }
  if (error instanceof TypeError) return 'Tidak bisa terhubung ke server. Periksa koneksi kamu.';
  return 'Terjadi kesalahan. Coba lagi.';
}
