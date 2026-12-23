import { listInternalLinks, type LinkContext } from "../internal-links";
import type { ResolveInternalLinks } from "./types";

/**
 * Default `ResolveInternalLinks`: the site's own resolver (`listInternalLinks`
 * in ../internal-links.ts), i.e. the distinct indexable pages of the post's
 * language that its rendered body links to, counting both the links the
 * author wrote and the automatic entity links the build adds (first mention
 * of a covered company/model). Same code the content check and the build use,
 * so the count here is what readers get. Excludes the post itself.
 *
 * `ctx` is the content snapshot; when it carries no `siteIndex` (unit tests),
 * one is built from its non-draft posts.
 */
export function createDefaultInternalLinkResolver(ctx: LinkContext): ResolveInternalLinks {
  return (post) => listInternalLinks(post, ctx).map((l) => l.path);
}
