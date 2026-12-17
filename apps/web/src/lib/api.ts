/**
 * Calls to the Rekberin API. The session lives in an httpOnly cookie; requests that change data
 * carry the CSRF token from `GET /auth/session` (docs/02-ARSITEKTUR.md, "Keamanan off-chain").
 */
import type {
  AddDealPhotoRequest,
  CreateDealRequest,
  RegisterShipmentRequest,
} from '@rekberin/shared';
import type { Address, Hex } from 'viem';
import type { z } from 'zod';

import {
  addPhotoResponseSchema,
  dealViewSchema,
  errorBodySchema,
  markNotificationsReadResponseSchema,
  myDealsResponseSchema,
  nonceSchema,
  notificationsResponseSchema,
  offerResponseSchema,
  publicDealViewSchema,
  registerShipmentResponseSchema,
  sessionSchema,
  type Session,
} from './api-schemas';
import { config } from './config';

/** An error response of the API, with its stable code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  /** Required for requests that change data. */
  csrfToken?: string;
}

async function request<S extends z.ZodType>(
  path: string,
  schema: S,
  options: RequestOptions = {},
): Promise<z.output<S>> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.csrfToken !== undefined) headers['x-csrf-token'] = options.csrfToken;

  const response = await fetch(`${config.apiOrigin}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? null : JSON.stringify(options.body),
    credentials: 'include',
    cache: 'no-store',
  });
  const text = await response.text();
  const json: unknown = text === '' ? null : JSON.parse(text);
  if (!response.ok) {
    const body = errorBodySchema.safeParse(json);
    throw body.success
      ? new ApiError(response.status, body.data.error.code, body.data.error.message)
      : new ApiError(response.status, 'HTTP_ERROR', `HTTP ${String(response.status)}`);
  }
  return schema.parse(json);
}

export const api = {
  /** The current session, or null when nobody is signed in. */
  async session(): Promise<Session | null> {
    try {
      return await request('/auth/session', sessionSchema);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },

  nonce(address: Address) {
    return request(`/auth/nonce?address=${address}`, nonceSchema);
  },

  verify(message: string, signature: Hex) {
    return request('/auth/verify', sessionSchema, {
      method: 'POST',
      body: { message, signature },
    });
  },

  async logout(csrfToken: string): Promise<void> {
    const response = await fetch(`${config.apiOrigin}/auth/logout`, {
      method: 'POST',
      headers: { 'x-csrf-token': csrfToken },
      credentials: 'include',
    });
    if (!response.ok) throw new ApiError(response.status, 'HTTP_ERROR', 'Logout failed');
  },

  createDeal(session: Session, body: CreateDealRequest) {
    return request('/deals', dealViewSchema, {
      method: 'POST',
      body,
      csrfToken: session.csrfToken,
    });
  },

  deal(dealId: string) {
    return request(`/deals/${dealId}`, dealViewSchema);
  },

  addPhoto(session: Session, dealId: string, body: AddDealPhotoRequest) {
    return request(`/deals/${dealId}/media`, addPhotoResponseSchema, {
      method: 'POST',
      body,
      csrfToken: session.csrfToken,
    });
  },

  offer(dealId: string) {
    return request(`/deals/${dealId}/offer`, offerResponseSchema);
  },

  signOffer(session: Session, dealId: string, signature: Hex) {
    return request(`/deals/${dealId}/offer-signature`, dealViewSchema, {
      method: 'POST',
      body: { signature },
      csrfToken: session.csrfToken,
    });
  },

  registerShipment(session: Session, dealId: string, body: RegisterShipmentRequest) {
    return request(`/deals/${dealId}/shipment`, registerShipmentResponseSchema, {
      method: 'POST',
      body,
      csrfToken: session.csrfToken,
    });
  },

  publicDeal(code: string) {
    return request(`/d/${encodeURIComponent(code)}`, publicDealViewSchema);
  },

  myDeals(role?: 'seller' | 'buyer') {
    return request(`/me/deals${role === undefined ? '' : `?role=${role}`}`, myDealsResponseSchema);
  },

  /** The signed-in user's in-app notifications, newest first, with the unread count. */
  notifications(limit = 20) {
    return request(`/me/notifications?limit=${String(limit)}`, notificationsResponseSchema);
  },

  /** Marks the given notifications read, or every unread one. */
  markNotificationsRead(session: Session, ids?: string[]) {
    return request('/me/notifications/read', markNotificationsReadResponseSchema, {
      method: 'POST',
      body: ids === undefined ? {} : { ids },
      csrfToken: session.csrfToken,
    });
  },
};
