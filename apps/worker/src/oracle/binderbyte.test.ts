import { describe, expect, it } from 'vitest';

import { BinderbyteCourierProvider, parseWib } from './binderbyte.js';
import { CourierUnavailableError } from './courier.js';

const API_KEY = 'test-api-key';

/** Answers the provider's requests from a list, recording each URL it asked for. */
function fakeApi(...responses: (Response | Error)[]) {
  const urls: URL[] = [];
  const sleeps: number[] = [];
  const fetch: typeof globalThis.fetch = (input) => {
    urls.push(new URL(input instanceof Request ? input.url : input));
    const next = responses.shift();
    if (next === undefined) throw new Error('no more responses');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  const provider = new BinderbyteCourierProvider({
    apiKey: API_KEY,
    minIntervalMs: 0,
    fetch,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
  return { provider, urls, sleeps };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** The example of https://docs.binderbyte.com/docs/resi, trimmed. */
const DELIVERED = {
  status: 200,
  message: 'Successfully tracked package',
  data: {
    summary: {
      awb: 'JP1234567890',
      courier: 'J&T Express',
      service: 'EZ',
      status: 'DELIVERED',
      date: '2020-10-02 13:33:00',
      desc: '',
      amount: '10000',
      weight: '1',
    },
    detail: {
      origin: 'JAKARTA',
      destination: 'PRINGSEWU, PRINGSEWU',
      shipper: 'TOKO',
      receiver: 'BUDI',
    },
    history: [
      {
        date: '2020-10-04 10:44:00',
        desc: 'Paket telah diterima oleh BUDI',
        location: 'PRINGSEWU',
      },
      { date: '2020-10-03 08:10:00', desc: 'Paket akan dikirim ke alamat penerima', location: '' },
      { date: '2020-10-02 18:20:00', desc: 'Paket telah diterima oleh gerai', location: 'JAKARTA' },
    ],
  },
};

describe('parseWib', () => {
  it('reads the zoneless times of Binderbyte as WIB', () => {
    expect(parseWib('2020-10-02 13:33:00')).toEqual(new Date('2020-10-02T06:33:00Z'));
    expect(parseWib('2020-10-02 13:33')).toEqual(new Date('2020-10-02T06:33:00Z'));
  });

  it('ignores anything else', () => {
    expect(parseWib(undefined)).toBeUndefined();
    expect(parseWib('')).toBeUndefined();
    expect(parseWib('02/10/2020 13:33')).toBeUndefined();
  });
});

describe('BinderbyteCourierProvider', () => {
  it('asks for the parcel with the key, the courier code and the tracking number', async () => {
    const { provider, urls } = fakeApi(json(DELIVERED));
    await provider.track('idexpress', 'IDE123456789');
    expect(urls).toHaveLength(1);
    const url = urls.at(0);
    expect(url?.origin).toBe('https://api.binderbyte.com');
    expect(url?.pathname).toBe('/v1/track');
    expect(url?.searchParams.get('api_key')).toBe(API_KEY);
    expect(url?.searchParams.get('courier')).toBe('ide');
    expect(url?.searchParams.get('awb')).toBe('IDE123456789');
  });

  it('maps a delivered parcel, its history oldest first', async () => {
    const { provider } = fakeApi(json(DELIVERED));
    expect(await provider.track('jnt', 'JP1234567890')).toEqual({
      status: 'delivered',
      createdAt: new Date('2020-10-02T06:33:00Z'),
      destinationCity: 'PRINGSEWU, PRINGSEWU',
      deliveredAt: new Date('2020-10-04T03:44:00Z'),
      events: [
        {
          occurredAt: new Date('2020-10-02T11:20:00Z'),
          description: 'Paket telah diterima oleh gerai',
          location: 'JAKARTA',
        },
        {
          occurredAt: new Date('2020-10-03T01:10:00Z'),
          description: 'Paket akan dikirim ke alamat penerima',
        },
        {
          occurredAt: new Date('2020-10-04T03:44:00Z'),
          description: 'Paket telah diterima oleh BUDI',
          location: 'PRINGSEWU',
        },
      ],
    });
  });

  it('treats any other status as in transit', async () => {
    const onProcess = {
      ...DELIVERED,
      data: {
        ...DELIVERED.data,
        summary: { ...DELIVERED.data.summary, status: 'ON PROCESS' },
        history: DELIVERED.data.history.slice(1),
      },
    };
    const result = await fakeApi(json(onProcess)).provider.track('jnt', 'JP1234567890');
    expect(result.status).toBe('in_transit');
    expect(result.deliveredAt).toBeUndefined();
    expect(result.events).toHaveLength(2);
  });

  it('takes the first event as the waybill age when it is older than the summary date', async () => {
    const early = {
      ...DELIVERED,
      data: {
        ...DELIVERED.data,
        summary: { ...DELIVERED.data.summary, date: '2020-10-03 09:00:00' },
      },
    };
    const result = await fakeApi(json(early)).provider.track('jnt', 'JP1234567890');
    expect(result.createdAt).toEqual(new Date('2020-10-02T11:20:00Z'));
  });

  it('reports an unknown number as not found', async () => {
    const byStatus = fakeApi(json({ status: 404, message: 'Data not found' }, 404));
    expect(await byStatus.provider.track('jne', 'JNE000')).toEqual({
      status: 'not_found',
      events: [],
    });
    const byMessage = fakeApi(json({ status: 400, message: 'Resi tidak ditemukan' }, 400));
    expect((await byMessage.provider.track('jne', 'JNE000')).status).toBe('not_found');
  });

  it('retries rate limits and outages, waiting as long as asked', async () => {
    const { provider, urls, sleeps } = fakeApi(
      json({ status: 429, message: 'Too many requests' }, 429, { 'retry-after': '3' }),
      new TypeError('fetch failed'),
      json(DELIVERED),
    );
    expect((await provider.track('jnt', 'JP1234567890')).status).toBe('delivered');
    expect(urls).toHaveLength(3);
    expect(sleeps).toEqual([3_000, 2_000]);
  });

  it('gives up after three tries without leaking the key or the number', async () => {
    const { provider, urls } = fakeApi(
      json({}, 503),
      json({}, 502),
      json({ status: 503, message: 'Maintenance' }, 503),
    );
    const failure = provider.track('jnt', 'JP1234567890');
    await expect(failure).rejects.toBeInstanceOf(CourierUnavailableError);
    await expect(failure).rejects.toThrow(/^Binderbyte did not answer: HTTP 503$/);
    expect(urls).toHaveLength(3);
  });

  it('does not retry a refused request', async () => {
    const { provider, urls } = fakeApi(json({ status: 400, message: 'Credit tidak cukup' }, 400));
    await expect(provider.track('jnt', 'JP1234567890')).rejects.toThrow(
      new CourierUnavailableError('Binderbyte refused the request: HTTP 400, Credit tidak cukup'),
    );
    expect(urls).toHaveLength(1);
  });

  it('refuses an answer without tracking data', async () => {
    const { provider } = fakeApi(json({ status: 200, message: 'ok' }));
    await expect(provider.track('jnt', 'JP1234567890')).rejects.toBeInstanceOf(
      CourierUnavailableError,
    );
  });
});
