import type { Clock } from '../../shared/types';
import { SYNC_COMPRESSION_THRESHOLD_BYTES, SYNC_DECOMPRESSED_LIMIT_BYTES } from './model';

export type EncodedRecord = { c: Clock; v?: unknown; z?: string };
export type DecodedRecord = { clock: Clock; value: unknown };

export function isClock(value: unknown): value is Clock {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    typeof value[0] === 'number' &&
    Number.isFinite(value[0]) &&
    value[0] >= 0 &&
    typeof value[1] === 'number' &&
    Number.isInteger(value[1]) &&
    value[1] >= 0 &&
    typeof value[2] === 'string' &&
    value[2].length > 0
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array | null {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function blobOf(bytes: Uint8Array): Blob {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Blob([buffer]);
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = blobOf(bytes).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = blobOf(bytes).stream().pipeThrough(new DecompressionStream('gzip'));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > SYNC_DECOMPRESSED_LIMIT_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output;
  } catch {
    return null;
  }
}

export async function encodeSyncRecord(clock: Clock, value: unknown): Promise<EncodedRecord> {
  const json = JSON.stringify(value);
  const rawBytes = new TextEncoder().encode(json);
  if (rawBytes.byteLength >= SYNC_COMPRESSION_THRESHOLD_BYTES && typeof CompressionStream !== 'undefined') {
    try {
      const compressed = bytesToBase64(await gzip(rawBytes));
      if (new TextEncoder().encode(compressed).byteLength < rawBytes.byteLength) {
        return { c: clock, z: compressed };
      }
    } catch {
      // Compression is an optimization; raw storage remains valid.
    }
  }
  return { c: clock, v: value };
}

export async function decodeSyncRecord(raw: unknown): Promise<DecodedRecord | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (!isClock(record.c)) return null;
  const hasV = Object.hasOwn(record, 'v');
  const hasZ = Object.hasOwn(record, 'z');
  if (hasV === hasZ) return null;
  if (hasV) return { clock: record.c, value: record.v };
  if (typeof record.z !== 'string') return null;
  const compressed = base64ToBytes(record.z);
  if (!compressed) return null;
  const bytes = await gunzip(compressed);
  if (!bytes) return null;
  if (bytes.byteLength > SYNC_DECOMPRESSED_LIMIT_BYTES) return null;
  try {
    return { clock: record.c, value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return null;
  }
}
