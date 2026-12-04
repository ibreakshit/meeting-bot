import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SchedulerState } from './types';

export interface McpKey {
  prefix: string;
  hash: string;
  owner: string;
  userId: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

type KeyStore = {
  read(): SchedulerState;
  update(mutator: (state: SchedulerState) => void): Promise<void>;
};

const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const summary = ({ name, prefix, createdAt, lastUsedAt }: McpKey) => ({ name, prefix, createdAt, lastUsedAt });

export function mcpKeys(store: KeyStore) {
  const windows = new Map<string, { expires: number; requests: number }>();
  return {
    list(owner: string) {
      return (store.read().mcpKeys || []).filter(item => item.owner === owner).map(summary);
    },
    async create(owner: string, userId: string, name: string) {
      const prefix = 'mbk_' + randomBytes(8).toString('hex');
      const key = prefix + '.' + randomBytes(32).toString('base64url');
      const entry: McpKey = { prefix, hash: hash(key), owner, userId, name, createdAt: new Date().toISOString() };
      let created = false;
      await store.update(state => {
        const entries = state.mcpKeys ||= [];
        if (entries.filter(item => item.owner === owner).length >= 20 || entries.some(item => item.prefix === prefix)) return;
        entries.push(entry);
        created = true;
      });
      return created ? { ...summary(entry), key } : undefined;
    },
    async revoke(owner: string, prefix: string) {
      let revoked = false;
      await store.update(state => {
        const entries = state.mcpKeys || [];
        state.mcpKeys = entries.filter(item => item.owner !== owner || item.prefix !== prefix);
        revoked = state.mcpKeys.length !== entries.length;
      });
      if (revoked) windows.delete(prefix);
      return revoked;
    },
    async authenticate(header: string | undefined, userId: string, allowed: (email: string) => boolean) {
      const match = /^Bearer (mbk_[a-f0-9]{16})\.[A-Za-z0-9_-]{43}$/i.exec(header || '');
      if (!match) return undefined;
      const entry = store.read().mcpKeys?.find(item => item.prefix === match[1]);
      if (!entry || entry.userId !== userId || !allowed(entry.owner) || !/^[a-f0-9]{64}$/.test(entry.hash)
        || !timingSafeEqual(Buffer.from(entry.hash, 'hex'), Buffer.from(hash(match[0].slice(7)), 'hex'))) return undefined;

      const now = Date.now();
      let window = windows.get(entry.prefix);
      if (!window || window.expires <= now) {
        for (const [prefix, tracked] of windows) if (tracked.expires <= now) windows.delete(prefix);
        window = { expires: now + 60_000, requests: 0 };
        windows.set(entry.prefix, window);
      }
      if (++window.requests > 60) return { limited: true as const, retryAfter: Math.ceil((window.expires - now) / 1000) };

      // Coarsen persisted usage to one write per minute. A queued update never resurrects a revoked key.
      if (!entry.lastUsedAt || now - Date.parse(entry.lastUsedAt) >= 60_000) {
        let active = false;
        await store.update(state => {
          const current = state.mcpKeys?.find(item => item.prefix === entry.prefix && item.hash === entry.hash);
          if (!current) return;
          active = true;
          if (!current.lastUsedAt || now - Date.parse(current.lastUsedAt) >= 60_000) current.lastUsedAt = new Date(now).toISOString();
        });
        if (!active) return undefined;
      }
      return { limited: false as const, prefix: entry.prefix };
    },
  };
}
