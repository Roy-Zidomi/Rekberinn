import { Body, Controller, Get, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { ErrorBody } from './common/api-error.js';
import { parseEnv } from './config/env.js';
import { REDACTED_PATHS } from './logging/logging.module.js';
import { createTestApp, testEnv } from './testing/app.js';

const probeSchema = z.strictObject({
  amount: z.string().regex(/^\d+$/),
  note: z.string().optional(),
});

function errorOf(response: Response): ErrorBody['error'] {
  return (response.body as ErrorBody).error;
}

@Controller('probe')
class ProbeController {
  @Post()
  echo(
    @Body({ schema: probeSchema }) body: z.infer<typeof probeSchema>,
  ): z.infer<typeof probeSchema> {
    return body;
  }

  @Get('boom')
  boom(): never {
    throw new Error('secret connection string in a stack trace');
  }
}

describe('API foundation', () => {
  const env = testEnv();
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp(env, { controllers: [ProbeController] });
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers the liveness probe and tags every response with a request id', async () => {
    const response = await request(app.getHttpServer()).get('/health').expect(200);

    expect(response.body).toEqual({ status: 'ok', service: 'api' });
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);

    const traced = await request(app.getHttpServer())
      .get('/health')
      .set('x-request-id', 'trace-123')
      .expect(200);
    expect(traced.headers['x-request-id']).toBe('trace-123');
  });

  it('reports not ready while the database is unreachable', async () => {
    const response = await request(app.getHttpServer()).get('/health/ready').expect(503);

    expect(errorOf(response)).toEqual({ code: 'NOT_READY', message: 'Database is unreachable' });
  });

  it('formats unknown routes as NOT_FOUND with the request id', async () => {
    const response = await request(app.getHttpServer())
      .get('/nope')
      .set('x-request-id', 'req-404')
      .expect(404);

    expect(response.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Cannot GET /nope' },
      requestId: 'req-404',
    });
  });

  it('turns schema failures into VALIDATION_FAILED with one detail per field', async () => {
    const response = await request(app.getHttpServer())
      .post('/probe')
      .send({ amount: 12, extra: true })
      .expect(400);

    expect(errorOf(response).code).toBe('VALIDATION_FAILED');
    expect(errorOf(response).details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'amount' }),
        expect.objectContaining({ path: '' }),
      ]),
    );
  });

  it('passes the parsed body to the handler', async () => {
    const response = await request(app.getHttpServer())
      .post('/probe')
      .send({ amount: '650000000' })
      .expect(201);

    expect(response.body).toEqual({ amount: '650000000' });
  });

  it('rejects malformed JSON as BAD_REQUEST', async () => {
    const response = await request(app.getHttpServer())
      .post('/probe')
      .set('content-type', 'application/json')
      .send('{"amount":')
      .expect(400);

    expect(errorOf(response).code).toBe('BAD_REQUEST');
  });

  it('hides the details of server errors', async () => {
    const response = await request(app.getHttpServer()).get('/probe/boom').expect(500);

    expect(errorOf(response)).toEqual({ code: 'INTERNAL', message: 'Internal server error' });
    expect(JSON.stringify(response.body)).not.toContain('secret');
  });

  it('serves the OpenAPI document at /docs', async () => {
    const response = await request(app.getHttpServer()).get('/docs-json').expect(200);

    const document = response.body as { info: { title: string }; paths: Record<string, unknown> };

    expect(document.info.title).toBe('Rekberin API');
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining(['/health', '/health/ready']),
    );
    await request(app.getHttpServer()).get('/docs').expect(200);
  });

  it('allows credentialed requests from the web origin only', async () => {
    const allowed = await request(app.getHttpServer())
      .options('/health')
      .set('origin', 'http://localhost:3000')
      .set('access-control-request-method', 'POST');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');

    const other = await request(app.getHttpServer())
      .options('/health')
      .set('origin', 'https://evil.example')
      .set('access-control-request-method', 'POST');
    // The header always names the web origin, so a browser on any other origin refuses the
    // response.
    expect(other.headers['access-control-allow-origin']).toBe('http://localhost:3000');
  });

  it('keeps credentials out of the logs', () => {
    expect(REDACTED_PATHS).toEqual(
      expect.arrayContaining(['req.headers.cookie', 'res.headers["set-cookie"]']),
    );
  });
});

describe('parseEnv', () => {
  it('applies defaults and normalises the web origin', () => {
    const env = parseEnv({ DATABASE_URL: 'postgres://x', WEB_ORIGIN: 'http://localhost:3000/' });

    expect(env).toMatchObject({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      API_PORT: 4000,
      WEB_ORIGIN: 'http://localhost:3000',
    });
  });

  it('stops on a missing or invalid value', () => {
    expect(() => parseEnv({})).toThrow('DATABASE_URL');
    expect(() => parseEnv({ DATABASE_URL: 'postgres://x', API_PORT: 'eighty' })).toThrow(
      'API_PORT',
    );
  });
});
