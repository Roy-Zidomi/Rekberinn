/**
 * Adapter skeleton for Binderbyte's tracking API (`COURIER_PROVIDER=binderbyte`), written from
 * https://docs.binderbyte.com/docs/resi as read on 2026-12-17 and not yet run against the live
 * API: `GET https://api.binderbyte.com/v1/track?api_key=…&courier=…&awb=…`, which answers
 * `{ status, message, data: { summary, detail, history } }`.
 *
 * The docs leave gaps, each handled so that no doubt can open a dispute, since an invalid
 * verdict does:
 * - Only `DELIVERED` and `ON PROCESS` are documented statuses; any other counts as in transit.
 * - Times carry no zone; they are read as WIB (UTC+7). The verdict allows for WITA and WIT.
 * - The answer for an unknown number is undocumented: HTTP 404, or a message saying the data
 *   was not found, counts as not found; any other refusal says nothing about the parcel.
 * - JNE also wants the last five digits of a phone number (`number`). Rekberin does not collect
 *   it yet, so JNE numbers may not be trackable through this adapter.
 */
import type { CourierCode } from '@rekberin/shared';
import { z } from 'zod';

import {
  CourierUnavailableError,
  type CourierProvider,
  type TrackingEvent,
  type TrackingResult,
} from './courier.js';
import { RateLimiter, retryAfterMs, RetryableError, withRetry, type Sleep } from './request.js';

const ENDPOINT = 'https://api.binderbyte.com/v1/track';

/** Binderbyte's courier codes; only ID Express differs from Rekberin's. */
const COURIER_CODES: Readonly<Record<CourierCode, string>> = {
  jne: 'jne',
  jnt: 'jnt',
  sicepat: 'sicepat',
  anteraja: 'anteraja',
  spx: 'spx',
  pos: 'pos',
  tiki: 'tiki',
  ninja: 'ninja',
  lion: 'lion',
  idexpress: 'ide',
};

const responseSchema = z.object({
  status: z.number(),
  message: z.string().optional(),
  data: z
    .object({
      summary: z.object({ status: z.string(), date: z.string().optional() }),
      detail: z.object({ destination: z.string().optional() }).optional(),
      history: z
        .array(z.object({ date: z.string(), desc: z.string(), location: z.string().optional() }))
        .default([]),
    })
    .optional(),
});

type BinderbyteResponse = z.infer<typeof responseSchema>;

const DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/;
const NOT_FOUND = /not found|tidak ditemukan/i;

/** `2020-10-02 13:33:00` read as WIB; undefined for anything else. */
export function parseWib(value: string | undefined): Date | undefined {
  if (value === undefined || !DATE_TIME.test(value.trim())) return undefined;
  const date = new Date(`${value.trim().replace(' ', 'T')}+07:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export interface BinderbyteOptions {
  apiKey: string;
  /** Pause between two requests of this process. Defaults to 500 ms. */
  minIntervalMs?: number;
  /** Tries per check, the first included. Defaults to 3. */
  attempts?: number;
  /** Per request. Defaults to 10 seconds. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  sleep?: Sleep;
}

export class BinderbyteCourierProvider implements CourierProvider {
  readonly name = 'binderbyte';
  private readonly limiter: RateLimiter;
  private readonly fetch: typeof fetch;

  constructor(private readonly options: BinderbyteOptions) {
    this.limiter = new RateLimiter(options.minIntervalMs ?? 500, options.sleep);
    this.fetch = options.fetch ?? fetch;
  }

  async track(courier: CourierCode, trackingNumber: string): Promise<TrackingResult> {
    const url = new URL(ENDPOINT);
    url.searchParams.set('api_key', this.options.apiKey);
    url.searchParams.set('courier', COURIER_CODES[courier]);
    url.searchParams.set('awb', trackingNumber);

    try {
      return await withRetry(() => this.request(url), {
        attempts: this.options.attempts ?? 3,
        baseDelayMs: 1_000,
        maxDelayMs: 8_000,
        ...(this.options.sleep === undefined ? {} : { sleep: this.options.sleep }),
      });
    } catch (error) {
      if (error instanceof CourierUnavailableError) throw error;
      // The URL holds the API key and the tracking number, so it never goes into an error.
      throw new CourierUnavailableError(
        `Binderbyte did not answer: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  private async request(url: URL): Promise<TrackingResult> {
    await this.limiter.wait();
    let response: Response;
    try {
      response = await this.fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      });
    } catch (error) {
      throw new RetryableError(error instanceof Error ? error.name : 'request failed');
    }
    if (response.status === 429 || response.status >= 500) {
      throw new RetryableError(
        `HTTP ${String(response.status)}`,
        retryAfterMs(response.headers.get('retry-after')),
      );
    }

    let body: BinderbyteResponse | undefined;
    try {
      const parsed = responseSchema.safeParse(await response.json());
      body = parsed.success ? parsed.data : undefined;
    } catch {
      body = undefined;
    }
    const status = body?.status ?? response.status;
    if (response.status === 404 || status === 404 || NOT_FOUND.test(body?.message ?? '')) {
      return { status: 'not_found', events: [] };
    }
    if (!response.ok || status !== 200) {
      // A refused key, an exhausted credit or a missing parameter: nothing about the parcel.
      throw new CourierUnavailableError(
        `Binderbyte refused the request: HTTP ${String(response.status)}${body?.message === undefined ? '' : `, ${body.message}`}`,
      );
    }
    if (body?.data === undefined) {
      throw new CourierUnavailableError('Binderbyte answered without tracking data');
    }
    return toResult(body.data);
  }
}

function toResult(data: NonNullable<BinderbyteResponse['data']>): TrackingResult {
  // Binderbyte lists the newest event first.
  const events: TrackingEvent[] = data.history
    .map((entry) => {
      const occurredAt = parseWib(entry.date);
      if (occurredAt === undefined) return undefined;
      const location = entry.location?.trim();
      return {
        occurredAt,
        description: entry.desc.trim(),
        ...(location === undefined || location === '' ? {} : { location }),
      };
    })
    .filter((event): event is TrackingEvent => event !== undefined && event.description !== '')
    .reverse();

  // `summary.date` is undocumented; the example suggests the shipping date. The earlier of it
  // and the first event is the waybill's age either way.
  const times = [parseWib(data.summary.date), events[0]?.occurredAt]
    .filter((date): date is Date => date !== undefined)
    .map((date) => date.getTime());
  const destination = data.detail?.destination?.trim();
  const delivered = data.summary.status.trim().toUpperCase() === 'DELIVERED';
  const deliveredAt = delivered ? events.at(-1)?.occurredAt : undefined;

  return {
    status: delivered ? 'delivered' : 'in_transit',
    ...(times.length === 0 ? {} : { createdAt: new Date(Math.min(...times)) }),
    ...(destination === undefined || destination === '' ? {} : { destinationCity: destination }),
    ...(deliveredAt === undefined ? {} : { deliveredAt }),
    events,
  };
}
