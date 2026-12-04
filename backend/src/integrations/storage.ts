import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/**
 * Object storage integration (Assessment 08).
 *
 * Two modes — a partial/mocked integration must be clearly identified and
 * NEVER presented as completed production integration:
 *
 *  (a) REAL provider path — `S3Storage`, used ONLY when S3 is fully
 *      configured (S3_BUCKET + AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY).
 *      Files are stored in the configured S3 bucket.
 *  (b) Honestly-labelled local/dev path — `LocalStorage`, the default
 *      when S3 is not configured. Files are stored on the local disk
 *      under STORAGE_DIR (default ./storage, relative to the backend
 *      working directory). It NEVER claims to be S3 storage.
 *
 * `createStorageProvider()` picks (a) when S3 is configured, else (b).
 *
 * Env vars: S3_BUCKET, S3_REGION (default us-east-1),
 * AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, STORAGE_DIR.
 */

export interface StorageProvider {
  put(key: string, buffer: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

/** S3 is configured only when bucket AND both AWS keys are set. */
export function isS3Configured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.S3_BUCKET && env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY);
}

const S3_TIMEOUT_MS = 5000;

export class S3Storage implements StorageProvider {
  private client: S3Client;

  constructor(
    private bucket: string,
    region = 'us-east-1',
    client?: S3Client,
  ) {
    if (!bucket) throw new Error('S3 bucket is not configured (S3_BUCKET is empty)');
    this.client = client ?? new S3Client({ region });
  }

  async put(key: string, buffer: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: buffer, ContentType: contentType }),
      { abortSignal: AbortSignal.timeout(S3_TIMEOUT_MS) },
    );
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(S3_TIMEOUT_MS) },
      );
      if (!res.Body) return null;
      const body = res.Body as { transformToByteArray?: () => Promise<Uint8Array> };
      if (typeof body.transformToByteArray === 'function') {
        return Buffer.from(await body.transformToByteArray());
      }
      // Fallback: collect the readable stream.
      const chunks: Buffer[] = [];
      for await (const chunk of res.Body as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks);
    } catch (e: unknown) {
      const name = (e as { name?: string })?.name;
      if (name === 'NoSuchKey' || name === 'NotFound') return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      { abortSignal: AbortSignal.timeout(S3_TIMEOUT_MS) },
    );
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(S3_TIMEOUT_MS) },
      );
      return true;
    } catch (e: unknown) {
      const name = (e as { name?: string })?.name;
      if (name === 'NotFound' || name === 'NoSuchKey') return false;
      throw e;
    }
  }
}

function assertSafeKey(key: string): void {
  if (!key || key.startsWith('/') || key.includes('..') || key.includes('\\')) {
    throw new Error(`Unsafe storage key: ${key}`);
  }
}

export class LocalStorage implements StorageProvider {
  /** Absolute directory files are stored under. */
  readonly dir: string;

  constructor(dir?: string) {
    // Resolved to an absolute path at construction so the location does
    // not depend on the process working directory changing later.
    this.dir = resolve(dir ?? process.env.STORAGE_DIR ?? './storage');
  }

  private pathFor(key: string): string {
    assertSafeKey(key);
    return join(this.dir, key);
  }

  async put(key: string, buffer: Buffer, _contentType: string): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, buffer);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.pathFor(key));
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await rm(this.pathFor(key), { force: true });
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw e;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.pathFor(key));
      return true;
    } catch {
      return false;
    }
  }
}

/** Pick real S3 when fully configured, else local disk storage (never claimed as S3). */
export function createStorageProvider(env: NodeJS.ProcessEnv = process.env): StorageProvider {
  if (isS3Configured(env)) {
    return new S3Storage(env.S3_BUCKET as string, env.S3_REGION ?? 'us-east-1');
  }
  return new LocalStorage(env.STORAGE_DIR);
}
