import fs from 'node:fs';
import path from 'node:path';
import type { DeskState } from '../shared/types.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'desk-state-v5.json');
const REDIS_KEY = 'aegis-desk:state:v5';

function getRedisConfig(): { url: string; token: string } | null {
  let url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').trim();
  let token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
  if (!url || !token) {
    // Also detect custom-prefixed Vercel Storage Upstash/KV variables
    for (const [k, v] of Object.entries(process.env)) {
      if (!url && v && (k.endsWith('_REDIS_REST_URL') || k.endsWith('_KV_REST_API_URL'))) {
        url = v.trim();
      }
      if (!token && v && (k.endsWith('_REDIS_REST_TOKEN') || k.endsWith('_KV_REST_API_TOKEN'))) {
        token = v.trim();
      }
    }
  }
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

export function isCloudStorageEnabled(): boolean {
  return getRedisConfig() !== null;
}

export function loadStateSync(): DeskState | null {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as DeskState;
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveStateSync(state: DeskState): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf-8');
    fs.renameSync(tmp, STATE_FILE);
  } catch {
    // non-fatal (e.g. read-only serverless fs)
  }
}

export async function loadStateAsync(): Promise<DeskState | null> {
  const redis = getRedisConfig();
  if (redis) {
    try {
      const res = await fetch(`${redis.url}/get/${encodeURIComponent(REDIS_KEY)}`, {
        headers: { Authorization: `Bearer ${redis.token}` },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const json = (await res.json()) as { result?: string | null };
        if (json.result) {
          return JSON.parse(json.result) as DeskState;
        }
      }
    } catch {
      // fall through
    }
    return null;
  }
  return loadStateSync();
}

export async function saveStateAsync(state: DeskState): Promise<void> {
  const redis = getRedisConfig();
  if (redis) {
    try {
      await fetch(`${redis.url}/set/${encodeURIComponent(REDIS_KEY)}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${redis.token}`,
          'Content-Type': 'text/plain',
        },
        body: JSON.stringify(state),
        signal: AbortSignal.timeout(6000),
      });
    } catch {
      // non-fatal
    }
    return;
  }
  saveStateSync(state);
}
