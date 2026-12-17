import { existsSync } from 'node:fs';

import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { createTestDatabase } from '@rekberin/db/testing';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Environment overrides that point the API at the test database and test bucket. */
    apiEnv: Record<string, string>;
    rpcUrl: string;
  }
}

/** Kept apart from `rekberin-media`, so tests never touch development uploads. */
const TEST_BUCKET = 'rekberin-test-api-media';

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set: start Docker Compose and fill in .env first`);
  }
  return value;
}

/** Creates the test bucket, or empties it if it exists. */
async function resetBucket(client: S3Client): Promise<void> {
  try {
    await client.send(new CreateBucketCommand({ Bucket: TEST_BUCKET }));
  } catch (error) {
    if (!(error instanceof S3ServiceException && error.$metadata.httpStatusCode === 409))
      throw error;
  }
  for (;;) {
    const page = await client.send(new ListObjectsV2Command({ Bucket: TEST_BUCKET }));
    const keys = (page.Contents ?? []).flatMap((object) =>
      object.Key === undefined ? [] : [{ Key: object.Key }],
    );
    if (keys.length === 0) return;
    await client.send(new DeleteObjectsCommand({ Bucket: TEST_BUCKET, Delete: { Objects: keys } }));
  }
}

/**
 * Recreates rekberin_test_api from db/migrations and resets the test bucket before the
 * integration tests of the API.
 */
export default async function setup(project: TestProject): Promise<void> {
  const envFile = new URL('../../.env', import.meta.url);
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const s3 = {
    S3_ENDPOINT: required('S3_ENDPOINT'),
    S3_ACCESS_KEY: required('S3_ACCESS_KEY'),
    S3_SECRET_KEY: required('S3_SECRET_KEY'),
    S3_BUCKET_MEDIA: TEST_BUCKET,
  };
  const client = new S3Client({
    endpoint: s3.S3_ENDPOINT,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: s3.S3_ACCESS_KEY, secretAccessKey: s3.S3_SECRET_KEY },
  });
  try {
    await resetBucket(client);
  } finally {
    client.destroy();
  }

  project.provide('apiEnv', {
    DATABASE_URL: await createTestDatabase(required('DATABASE_URL'), 'rekberin_test_api'),
    ...s3,
  });
  project.provide('rpcUrl', process.env.RPC_URL ?? 'http://localhost:8545');
}
