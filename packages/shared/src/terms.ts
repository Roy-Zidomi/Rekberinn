import type { Hex } from 'viem';

import type { DealCategory, DealPhotoMimeType } from './deal.js';
import { canonicalJson, hashCanonicalJson } from './jcs.js';

/** Version of the terms document. Bump it, never reshape version 1, when the fields change. */
export const TERMS_VERSION = 1;

export interface TermsPhoto {
  position: number;
  /** SHA-256 of the uploaded file, so `termsHash` binds the photos. */
  sha256: Hex;
  mimeType: DealPhotoMimeType;
}

/**
 * What the seller describes and signs over through `Offer.termsHash`. Price, token, windows and
 * expiry are not repeated here: they are fields of the signed `Offer` itself.
 */
export interface DealTerms {
  version: typeof TERMS_VERSION;
  title: string;
  description: string;
  category: DealCategory;
  photos: TermsPhoto[];
}

export type DealTermsInput = Omit<DealTerms, 'version'>;

/** Builds the terms with photos in position order and lowercase hashes. */
export function buildTerms(input: DealTermsInput): DealTerms {
  return {
    version: TERMS_VERSION,
    title: input.title,
    description: input.description,
    category: input.category,
    photos: [...input.photos]
      .sort((a, b) => a.position - b.position)
      .map((photo) => ({
        position: photo.position,
        sha256: photo.sha256.toLowerCase() as Hex,
        mimeType: photo.mimeType,
      })),
  };
}

/** The terms as RFC 8785 canonical JSON, the exact text that is hashed. */
export function canonicalTerms(terms: DealTerms): string {
  return canonicalJson(terms);
}

/** `termsHash = keccak256(JCS(terms))`. */
export function hashTerms(terms: DealTerms): Hex {
  return hashCanonicalJson(terms);
}
