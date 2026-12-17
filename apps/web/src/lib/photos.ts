import {
  DEAL_PHOTO_MAX_BYTES,
  DEAL_PHOTO_MAX_COUNT,
  DEAL_PHOTO_MIME_TYPES,
  type DealPhotoMimeType,
} from '@rekberin/shared';
import { bytesToHex, type Hex } from 'viem';

export { DEAL_PHOTO_MAX_COUNT };

export function photoMimeType(type: string): DealPhotoMimeType | null {
  return DEAL_PHOTO_MIME_TYPES.find((candidate) => candidate === type) ?? null;
}

/** Why a file cannot be a listing photo, or null when it can. */
export function photoProblem(file: File): string | null {
  if (photoMimeType(file.type) === null) return `${file.name}: pakai JPG, PNG, atau WebP`;
  if (file.size > DEAL_PHOTO_MAX_BYTES) return `${file.name}: maksimal 10 MB`;
  if (file.size === 0) return `${file.name}: file kosong`;
  return null;
}

/** SHA-256 of the bytes, which the upload URL makes storage verify. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<Hex> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}
