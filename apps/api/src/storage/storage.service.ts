import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';

import { ENV, type Env } from '../config/env.js';

/** Presigned URLs live 5 minutes (docs/02-ARSITEKTUR.md, "Keamanan off-chain"). */
export const PRESIGN_TTL_SECONDS = 5 * 60;

/** MinIO ignores the region, but SigV4 signs one. */
const REGION = 'us-east-1';

export interface UploadRequest {
  key: string;
  mimeType: string;
  sizeBytes: number;
  /** The 32-byte SHA-256 the uploaded bytes must have. */
  sha256: Buffer;
}

export interface PresignedUpload {
  url: string;
  method: 'PUT';
  /**
   * Headers the upload must send as given. `content-length` is signed too: the browser sets it
   * from the body, so the body must be exactly `sizeBytes` long.
   */
  headers: Record<string, string>;
  expiresAt: Date;
}

/** S3-compatible object storage with private buckets, reached through presigned URLs only. */
@Injectable()
export class StorageService implements OnApplicationShutdown {
  private readonly client: S3Client;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.client = new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: REGION,
      forcePathStyle: true,
      credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
      // Only the checksum we set ourselves: no SDK-chosen CRC32 that a browser could not send.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  /**
   * A URL that accepts exactly one file: the signature covers its type and length, and the
   * `x-amz-checksum-sha256` header makes storage refuse bytes with any other SHA-256.
   */
  async presignUpload(upload: UploadRequest): Promise<PresignedUpload> {
    const checksum = upload.sha256.toString('base64');
    const command = new PutObjectCommand({
      Bucket: this.env.S3_BUCKET_MEDIA,
      Key: upload.key,
      ContentType: upload.mimeType,
      ContentLength: upload.sizeBytes,
      ChecksumSHA256: checksum,
    });
    const url = await getSignedUrl(this.client, command, {
      expiresIn: PRESIGN_TTL_SECONDS,
      signableHeaders: new Set(['content-type', 'content-length']),
      // Kept as a header: storage verifies the body against a header, not a query parameter.
      unhoistableHeaders: new Set(['x-amz-checksum-sha256']),
    });
    return {
      url,
      method: 'PUT',
      headers: { 'content-type': upload.mimeType, 'x-amz-checksum-sha256': checksum },
      expiresAt: new Date(Date.now() + PRESIGN_TTL_SECONDS * 1000),
    };
  }

  /** A 5-minute read URL for a private object. */
  presignDownload(key: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.env.S3_BUCKET_MEDIA, Key: key }),
      { expiresIn: PRESIGN_TTL_SECONDS },
    );
  }

  /**
   * Whether the object exists with the expected SHA-256. Only our presigned URLs can write it,
   * and they make storage verify the checksum; comparing it again here costs one HEAD.
   */
  async hasUpload(key: string, sha256: Buffer): Promise<boolean> {
    try {
      const head = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.env.S3_BUCKET_MEDIA,
          Key: key,
          ChecksumMode: 'ENABLED',
        }),
      );
      return head.ChecksumSHA256 === undefined || head.ChecksumSHA256 === sha256.toString('base64');
    } catch (error) {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) {
        return false;
      }
      throw error;
    }
  }

  onApplicationShutdown(): void {
    this.client.destroy();
  }
}
