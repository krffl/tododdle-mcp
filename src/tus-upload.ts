import type { FileHandle } from 'node:fs/promises';

/**
 * A small TUS 1.0.0 client for video uploads. ToDoddle stores videos in Bunny
 * Stream, which takes only resumable (TUS) uploads. The upload session from
 * ToDoddle gives the endpoint, the signed headers to send with every request,
 * and the Upload-Metadata values.
 */
export interface TusUploadSession {
  endpoint: string;
  headers: Record<string, string>;
  metadata: Record<string, string>;
}

export interface TusUploadOptions {
  chunkBytes?: number;
  maxAttempts?: number;
  retryDelayMs?: number;
  fetch?: typeof fetch;
}

const TUS_VERSION = '1.0.0';
const DEFAULT_CHUNK_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_RETRY_DELAY_MS = 1000;
// A PATCH that fails with one of these can be resumed from the server's offset.
const RETRYABLE_STATUSES = new Set([409, 423, 429, 500, 502, 503, 504]);

class TusStatusError extends Error {
  constructor(
    readonly step: string,
    readonly status: number
  ) {
    super(`Resumable upload failed while ${step} (${status})`);
    this.name = 'TusStatusError';
  }
}

function isRetryable(error: unknown): boolean {
  return error instanceof TusStatusError ? RETRYABLE_STATUSES.has(error.status) : true;
}

function encodeMetadata(metadata: Record<string, string>): string {
  return Object.entries(metadata)
    .filter(([key]) => /^[A-Za-z0-9_.-]+$/.test(key))
    .map(([key, value]) => `${key} ${Buffer.from(value, 'utf8').toString('base64')}`)
    .join(',');
}

function readOffset(response: Response, fileSize: number): number {
  const offset = Number(response.headers.get('upload-offset'));
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > fileSize) {
    throw new Error('Resumable upload returned an invalid offset');
  }
  return offset;
}

async function readChunk(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await file.read(buffer, filled, length - filled, position + filled);
    if (bytesRead === 0) throw new Error('The file became shorter during the upload');
    filled += bytesRead;
  }
  return buffer;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Uploads `fileSize` bytes from an open file. The caller owns and closes `file`. */
export async function uploadWithTus(
  session: TusUploadSession,
  file: FileHandle,
  fileSize: number,
  options: TusUploadOptions = {}
): Promise<void> {
  const send = options.fetch ?? fetch;
  const chunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

  const endpoint = new URL(session.endpoint);
  if (endpoint.protocol !== 'https:') throw new Error('Resumable upload endpoint must use HTTPS');
  const baseHeaders = { ...session.headers, 'Tus-Resumable': TUS_VERSION };

  const created = await send(endpoint, {
    method: 'POST',
    headers: {
      ...baseHeaders,
      'Upload-Length': String(fileSize),
      'Upload-Metadata': encodeMetadata(session.metadata),
    },
    redirect: 'manual',
  });
  if (created.status !== 201) throw new TusStatusError('starting', created.status);
  const location = created.headers.get('location');
  if (!location) throw new Error('Resumable upload returned no location');
  // The signed headers must only go to the upload service itself.
  const uploadUrl = new URL(location, endpoint);
  if (uploadUrl.origin !== endpoint.origin) {
    throw new Error('Resumable upload returned a location on another host');
  }

  let offset = 0;
  let failures = 0;
  while (offset < fileSize) {
    try {
      const chunk = await readChunk(file, offset, Math.min(chunkBytes, fileSize - offset));
      const response = await send(uploadUrl, {
        method: 'PATCH',
        headers: {
          ...baseHeaders,
          'Upload-Offset': String(offset),
          'Content-Type': 'application/offset+octet-stream',
        },
        body: new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
        redirect: 'manual',
      });
      if (response.status !== 204) throw new TusStatusError('sending data', response.status);
      const next = readOffset(response, fileSize);
      if (next <= offset) throw new Error('Resumable upload did not accept any data');
      offset = next;
      failures = 0;
    } catch (error) {
      failures += 1;
      if (failures >= maxAttempts || !isRetryable(error)) throw error;
      await wait(retryDelayMs * failures);
      // Ask the server how much it has before sending the rest.
      const status = await send(uploadUrl, {
        method: 'HEAD',
        headers: baseHeaders,
        redirect: 'manual',
      }).catch(() => null);
      if (status?.ok) offset = readOffset(status, fileSize);
    }
  }
}
