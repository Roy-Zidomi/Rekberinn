import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { type Response } from 'supertest';
import type { Address, Hex } from 'viem';
import { createSiweMessage } from 'viem/siwe';

import { SESSION_COOKIE } from '../auth/auth.constants.js';
import type { NonceResponse, SessionResponse } from '../auth/auth.schemas.js';

/** Anything that signs EIP-191 messages: a local test account or an Anvil account over RPC. */
export interface MessageSigner {
  address: Address;
  signMessage(args: { message: string }): Promise<Hex>;
}

export interface SiweMessageOptions {
  nonce: string;
  domain?: string;
  uri?: string;
  chainId?: number;
  expirationTime?: Date;
}

/** A SIWE message as the web app on http://localhost:3000 writes it for Anvil. */
export function siweMessage(address: Address, options: SiweMessageOptions): string {
  return createSiweMessage({
    address,
    domain: options.domain ?? 'localhost:3000',
    uri: options.uri ?? 'http://localhost:3000',
    chainId: options.chainId ?? 31337,
    nonce: options.nonce,
    version: '1',
    issuedAt: new Date(),
    statement: 'Masuk ke Rekberin',
    ...(options.expirationTime === undefined ? {} : { expirationTime: options.expirationTime }),
  });
}

export async function requestNonce(app: NestExpressApplication, address: Address): Promise<string> {
  const response = await request(app.getHttpServer())
    .get('/auth/nonce')
    .query({ address })
    .expect(200);
  return (response.body as NonceResponse).nonce;
}

/** The raw `Set-Cookie` line of the session cookie. */
export function sessionSetCookie(response: Response): string {
  const header: unknown = response.headers['set-cookie'];
  const lines = Array.isArray(header) ? header.filter((line) => typeof line === 'string') : [];
  const line = lines.find((value) => value.startsWith(`${SESSION_COOKIE}=`));
  if (line === undefined) throw new Error('The response sets no session cookie');
  return line;
}

/** `name=value` of the session cookie, as a browser sends it back. */
export function sessionCookie(response: Response): string {
  const line = sessionSetCookie(response);
  const end = line.indexOf(';');
  return end === -1 ? line : line.slice(0, end);
}

export interface TestSession {
  cookie: string;
  csrfToken: string;
  user: SessionResponse['user'];
}

/** Signs in through the real endpoints and keeps what a browser would keep. */
export async function signIn(
  app: NestExpressApplication,
  signer: MessageSigner,
): Promise<TestSession> {
  const nonce = await requestNonce(app, signer.address);
  const message = siweMessage(signer.address, { nonce });
  const signature = await signer.signMessage({ message });
  const response = await request(app.getHttpServer())
    .post('/auth/verify')
    .send({ message, signature })
    .expect(200);
  const body = response.body as SessionResponse;
  return { cookie: sessionCookie(response), csrfToken: body.csrfToken, user: body.user };
}
