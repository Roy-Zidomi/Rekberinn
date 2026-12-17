import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { testEnv } from '../testing/app.js';

import { PRESIGN_TTL_SECONDS, StorageService } from './storage.service.js';

describe('StorageService.presignUpload', () => {
  const storage = new StorageService(testEnv());
  const sha256 = createHash('sha256').update('photo').digest();

  it('signs the type, length and checksum headers into a 5-minute URL', async () => {
    const upload = await storage.presignUpload({
      key: 'deals/d1/photos/p1',
      mimeType: 'image/jpeg',
      sizeBytes: 1234,
      sha256,
    });
    const url = new URL(upload.url);

    expect(url.pathname).toBe('/rekberin-test-media/deals/d1/photos/p1');
    expect(url.searchParams.get('X-Amz-Expires')).toBe(String(PRESIGN_TTL_SECONDS));
    expect(url.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toEqual([
      'content-length',
      'content-type',
      'host',
      'x-amz-checksum-sha256',
    ]);
    // The checksum travels as a header, where storage verifies it against the body.
    expect(url.searchParams.has('x-amz-checksum-sha256')).toBe(false);
    expect(upload.headers).toEqual({
      'content-type': 'image/jpeg',
      'x-amz-checksum-sha256': sha256.toString('base64'),
    });
    expect(upload.method).toBe('PUT');
  });

  it('signs read URLs for 5 minutes', async () => {
    const url = new URL(await storage.presignDownload('deals/d1/photos/p1'));

    expect(url.searchParams.get('X-Amz-Expires')).toBe(String(PRESIGN_TTL_SECONDS));
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  });
});
