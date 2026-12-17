import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { RECOVERY_BUCKET, type RecoveryStore } from './mediaRecovery';

export function recoveryStore(): RecoveryStore {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !service) throw Error('No storage client');
  const db = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, {
      ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(25_000),
    }) },
  });
  const recordings = db.storage.from('recordings');
  const vault = db.storage.from(RECOVERY_BUCKET);
  return {
    async checkBuckets() {
      for (const id of ['recordings', RECOVERY_BUCKET]) {
        const { data, error } = await db.storage.getBucket(id);
        if (error || data?.id !== id || data.public !== false ||
          !('versioning_status' in data) || data.versioning_status !== 'DISABLED') {
          throw Error('Check bucket configuration');
        }
      }
    },
    async scan(worker) {
      const { data, error } = await db.rpc('pitcht_recovery_scan', { p_worker: worker });
      if (error || !data || data.busy) throw Error('Inventory unavailable');
      return data;
    },
    async copy(row) {
      const { data, error } = await recordings.info(row.path);
      if (error || !data || data.name !== row.path || data.size !== row.bytes ||
          data.etag !== row.tag || !data.version || !row.key.endsWith('-' +
            createHash('sha256').update(data.id + ':' + data.version).digest('hex'))) {
        throw Error('Upload changed before copy');
      }
      // Only the object identifiers traverse this process. Storage copies
      // the file internally with no client download, signed URL or overwrite.
      const result = await recordings.copy(row.path, row.key, { destinationBucket: RECOVERY_BUCKET });
      if (result.error) throw Error('Storage copy failed');
    },
    async expire(keys) {
      if (!keys.length || keys.some(k => !/^v1\/[0-9a-f]{64}-[0-9a-f]{64}$/.test(k))) {
        throw Error('Unexpected expiry target');
      }
      const { data, error } = await vault.remove(keys);
      if (error || !data || data.length !== keys.length || data.some(o => !keys.includes(o.name))) {
        throw Error('Expiry unconfirmed');
      }
    },
    async release(worker) {
      const { data, error } = await db.rpc('pitcht_recovery_scan', { p_worker: worker, p_release: true });
      if (error || !data?.released) throw Error('Lease release unconfirmed');
    },
  };
}
