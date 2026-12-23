import { randomUUID } from "node:crypto";
import type { Store } from "../store/types.js";

/**
 * Runs `fn` while holding a store lock, renewing it every third of its lifetime.
 * Returns null without calling `fn` if someone else holds the lock. `fn` gets a
 * function that turns true once a renewal failed (the lock may have been taken over).
 */
export async function withLock<T>(
  store: Store,
  name: string,
  ownerPrefix: string,
  ttlMs: number,
  clock: () => Date,
  fn: (lockLost: () => boolean) => Promise<T>,
): Promise<T | null> {
  const owner = `${ownerPrefix}:${randomUUID()}`;
  if (!(await store.tryAcquireLock(name, owner, ttlMs, clock()))) return null;
  let lost = false;
  const timer = setInterval(() => {
    void store
      .renewLock(name, owner, ttlMs, clock())
      .then((ok) => {
        if (!ok) lost = true;
      })
      .catch(() => undefined);
  }, Math.max(1_000, Math.floor(ttlMs / 3)));
  try {
    return await fn(() => lost);
  } finally {
    clearInterval(timer);
    await store.releaseLock(name, owner).catch(() => undefined);
  }
}
