import { randomUUID } from 'node:crypto';

export const RECOVERY_BUCKET = 'pitcht-recording-recovery';
const MAX_BYTES = 10_000_000_000;
// Start removal on day five. This leaves time for a missed daily run.
const EXPIRE_AFTER = 5 * 86_400_000;
const keyPattern = /^v1\/[a-f0-9]{64}-[a-f0-9]{64}$/;
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const sourcePattern = new RegExp('^' + uuid + '/' + uuid + '/(?:[0-9]{13}|' + uuid +
  ')[.](?:webm|audio[.]webm|mp4|mov|mkv|m4a)$');

type Item = { key: string; bytes: number; tag: string };
export type Source = Item & { path: string };
export type Inventory = {
  at: string; sources: Source[]; copies: (Item & { seen: string })[];
  missing: number; unlinked: number;
};
export type RecoveryStore = {
  checkBuckets(): Promise<void>;
  scan(worker: string): Promise<Inventory>;
  copy(source: Source): Promise<void>;
  expire(keys: string[]): Promise<void>;
  release(worker: string): Promise<void>;
};

function valid(o: Item) {
  return keyPattern.test(o.key) && Number.isSafeInteger(o.bytes) && o.bytes > 0 &&
    typeof o.tag === 'string' && o.tag.length > 0;
}

export function planRecovery(doc: Inventory, now = Date.now()) {
  const at = Date.parse(doc.at);
  if (!Number.isFinite(at) || Math.abs(now - at) > 90_000 || !Array.isArray(doc.sources) ||
      !Array.isArray(doc.copies) || ![doc.missing, doc.unlinked].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw Error('Invalid recovery inventory');
  }
  const paths = new Set<string>();
  const sources = new Map<string, Source>();
  for (const row of doc.sources) {
    if (!valid(row) || !sourcePattern.test(row.path) || paths.has(row.path) || sources.has(row.key)) {
      throw Error('Ambiguous recovery source');
    }
    sources.set(row.key, row);
    paths.add(row.path);
  }
  const saved = new Set<string>();
  const expire: string[] = [];
  let used = 0, retained = 0, mismatched = 0, multipart = 0;
  for (const obj of doc.copies) {
    const seen = Date.parse(obj.seen);
    if (!valid(obj) || saved.has(obj.key) || !Number.isFinite(seen) || seen > at) {
      throw Error('Unexpected recovery object');
    }
    saved.add(obj.key);
    used += obj.bytes;
    const row = sources.get(obj.key);
    if (row) {
      // A multipart ETag depends on chunk boundaries. An internal copy may
      // produce a single-part ETag. Never treat those as matching digests.
      if (row.bytes !== obj.bytes) mismatched++;
      else if (row.tag.includes('-') || obj.tag.includes('-')) multipart++;
      else if (row.tag !== obj.tag) mismatched++;
    } else if (at - seen >= EXPIRE_AFTER) expire.push(obj.key);
    else retained++;
  }
  const pending = doc.sources.filter(o => !saved.has(o.key));
  const projected = pending.reduce((total, item) => total + item.bytes, used);
  return { pending, expire, used, projected, retained, mismatched, multipart,
    limited: !Number.isSafeInteger(projected) || projected > MAX_BYTES };
}

export async function runRecovery(store: RecoveryStore, dryRun = false) {
  const worker = randomUUID();
  await store.checkBuckets();
  const first = await store.scan(worker);
  try {
    let doc = first;
    let plan = planRecovery(doc);
    let expired = 0, copied = 0, errors = 0;
    const deadline = Date.now() + 205_000;
    if (!dryRun) {
      // Prune only opaque, expired backup keys. Never mutate source objects.
      // Recheck under the lease before deletion and again before using capacity.
      if (plan.expire.length) {
        const fresh = planRecovery(await store.scan(worker));
        const stillExpired = new Set(fresh.expire);
        const keys = plan.expire.filter(k => stillExpired.has(k));
        for (let i = 0; i < keys.length && Date.now() < deadline; i += 50) {
          const batch = keys.slice(i, i + 50);
          await store.expire(batch);
          expired += batch.length;
        }
        doc = await store.scan(worker);
        plan = planRecovery(doc);
      }
      if (!plan.limited) {
        const queue = [...plan.pending];
        async function copyNext() {
          while (Date.now() < deadline) {
            const source = queue.shift();
            if (!source) return;
            try { await store.copy(source); copied++; }
            catch { errors++; }
          }
        }
        await Promise.all(Array.from({ length: 4 }, copyNext));
      }
      // Reconcile against a second database snapshot, even after a timeout
      // or a lost copy response. Never overwrite an existing recovery file.
      doc = await store.scan(worker);
      plan = planRecovery(doc);
    }
    return {
      ok: !plan.limited && !plan.pending.length && !plan.mismatched && !plan.expire.length && !errors,
      eligible: doc.sources.length, copies: doc.copies.length, copied, expired, errors,
      pending: plan.pending.length, due: plan.expire.length, retained: plan.retained,
      mismatched: plan.mismatched, multipart: plan.multipart, used: plan.used,
      projected: plan.projected, limited: plan.limited, missing: doc.missing, unlinked: doc.unlinked,
    };
  } finally {
    await store.release(worker);
  }
}
