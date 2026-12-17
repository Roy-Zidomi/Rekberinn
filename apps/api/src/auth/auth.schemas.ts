import { addressSchema, signatureSchema } from '@rekberin/shared';
import { z } from 'zod';

import { CSRF_HEADER } from './auth.constants.js';

export const nonceQuerySchema = z.object({ address: addressSchema });
export type NonceQuery = z.output<typeof nonceQuerySchema>;

export const nonceResponseSchema = z.object({
  nonce: z.string().describe('Goes into the SIWE message; it works once, for this address only'),
  expiresAt: z.iso.datetime(),
});
export type NonceResponse = z.input<typeof nonceResponseSchema>;

export const verifyBodySchema = z.strictObject({
  /** EIP-4361 messages are a few hundred characters; the cap keeps parsing cheap. */
  message: z.string().min(1).max(4096),
  signature: signatureSchema,
});
export type VerifyBody = z.output<typeof verifyBodySchema>;

export const sessionResponseSchema = z.object({
  user: z.object({
    id: z.uuid(),
    walletAddress: z.string(),
    displayName: z.string().nullable(),
    roles: z.array(z.enum(['admin', 'panelist'])),
  }),
  csrfToken: z
    .string()
    .describe(`Send it in the ${CSRF_HEADER} header of every request that changes data`),
});
export type SessionResponse = z.input<typeof sessionResponseSchema>;
