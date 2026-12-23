/**
 * What a single run may add to the clone, enforced twice: by the post-run tree check
 * (orchestrator) and again by the publisher on the exact set it stages.
 *
 *   AGENT_MAX_FILE_BYTES          largest added or changed file (default 1 MiB)
 *   AGENT_MAX_FILES_PER_RUN       paths added, changed or deleted by one run (default 100)
 *   AGENT_MAX_TOTAL_BYTES_PER_RUN sum of the sizes of added or changed files (default 8 MiB)
 *   AGENT_MAX_POSTS_PER_RUN       post files (content/posts/**) added or changed (default 10)
 *   AGENT_MAX_HUBS_PER_RUN        hub files (content/hubs/**) added or changed (default 2: one
 *                                 company's English and Turkish overview)
 *   AGENT_ENTITY_MAX_PRICE_FACTOR largest accepted price change of an entity, as a factor
 *                                 in either direction (default 3: from 3.00 to 9.00 or 1.00)
 */
export interface RunLimits {
  maxFileBytes: number;
  maxFiles: number;
  maxTotalBytes: number;
  maxPosts: number;
  /** Hub files (content/hubs/**) added or changed; optional for configs written before hubs. */
  maxHubs?: number;
}

export const DEFAULT_RUN_LIMITS: RunLimits = {
  maxFileBytes: 1024 * 1024,
  maxFiles: 100,
  maxTotalBytes: 8 * 1024 * 1024,
  maxPosts: 10,
  maxHubs: 2,
};

export const DEFAULT_ENTITY_MAX_PRICE_FACTOR = 3;

export interface SizedChange {
  path: string;
  /** Bytes on disk; null for a deletion. */
  size: number | null;
}

const isPost = (p: string): boolean => p.startsWith("content/posts/");
const isHub = (p: string): boolean => p.startsWith("content/hubs/");

/** Returns human-readable limit violations for a set of changes (empty when within limits). */
export function checkRunLimits(changes: readonly SizedChange[], limits: RunLimits): string[] {
  const problems: string[] = [];
  if (changes.length > limits.maxFiles) problems.push(`${changes.length} paths changed, more than the limit of ${limits.maxFiles}`);
  const posts = changes.filter((c) => c.size !== null && isPost(c.path)).length;
  if (posts > limits.maxPosts) problems.push(`${posts} post files added or changed, more than the limit of ${limits.maxPosts}`);
  const maxHubs = limits.maxHubs ?? DEFAULT_RUN_LIMITS.maxHubs!;
  const hubs = changes.filter((c) => isHub(c.path)).length;
  if (hubs > maxHubs) problems.push(`${hubs} hub files added, changed or deleted, more than the limit of ${maxHubs}`);
  let total = 0;
  const big: string[] = [];
  for (const c of changes) {
    if (c.size === null) continue;
    total += c.size;
    if (c.size > limits.maxFileBytes) big.push(c.path);
  }
  if (big.length > 0) problems.push(`${big.length} file(s) larger than ${limits.maxFileBytes} bytes: ${big.slice(0, 5).join(", ")}`);
  if (total > limits.maxTotalBytes) problems.push(`${total} bytes added or changed, more than the limit of ${limits.maxTotalBytes}`);
  return problems;
}
