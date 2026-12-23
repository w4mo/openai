import type { Post } from "../../repository";
import { DAY, contentTokens, dayMs, jaccard, jaccardSorted, shingles } from "../text";
import type { QualityIssue, World } from "../types";

const normText = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Later post first: the newer file is the one to change. */
const newerFirst = (a: Post, b: Post) => dayMs(b.publishedAt) - dayMs(a.publishedAt) || b.slug.localeCompare(a.slug);

/** Rule family 7: near-duplicates, cannibalisation, identical descriptions and seoTitles. */
export function duplicationRules(world: World, emit: (issue: QualityIssue) => void): void {
  const d = world.config.duplication;
  const byLang = new Map<string, Post[]>();
  for (const p of world.posts) byLang.set(p.lang, [...(byLang.get(p.lang) ?? []), p]);

  for (const posts of byLang.values()) {
    // Shingle sets as sorted arrays: the pairwise Jaccard is a linear merge (every pair of posts is compared).
    const sh = posts.map((p) => Uint32Array.from(shingles(world.analysis(p).proseText, p.lang, d.shingleSize)).sort());
    const tt = posts.map((p) => new Set(contentTokens(p.title)));
    const files = new Map<Post, string>();
    const fileOf = (p: Post) => files.get(p) ?? files.set(p, world.fileOfPost(p)).get(p)!;
    const minBody = Math.min(d.nearDuplicateJaccard, d.similarWarnJaccard);
    for (let i = 0; i < posts.length; i++) {
      for (let j = i + 1; j < posts.length; j++) {
        const [x, y] = [posts[i]!, posts[j]!];
        if (x.translationKey === y.translationKey) continue;
        const [later, earlier] = newerFirst(x, y) <= 0 ? [x, y] : [y, x];
        const laterFile = fileOf(later);
        const earlierFile = fileOf(earlier);

        // Jaccard is at most min(|A|, |B|) / max(|A|, |B|): skip the merge when that bound is already below both limits.
        const [a, b] = [sh[i]!, sh[j]!];
        const bound = Math.min(a.length, b.length) / Math.max(a.length, b.length, 1);
        const sim = bound < minBody ? 0 : jaccardSorted(a, b);
        if (sim >= d.nearDuplicateJaccard) {
          emit({
            ruleId: "duplication/near-duplicate",
            severity: "error",
            file: laterFile,
            field: "body",
            message: `body is a near-duplicate of ${earlierFile} (${Math.round(sim * 100)}% shared ${d.shingleSize}-word sequences; limit ${Math.round(d.nearDuplicateJaccard * 100)}%)`,
            hint: "Do not publish a rewording of an existing post. Update the existing post instead (new facts, new updatedAt), or write about a different question with its own sources and table.",
            related: [earlierFile],
          });
        } else if (sim >= d.similarWarnJaccard) {
          emit({
            ruleId: "duplication/similar-body",
            severity: "warning",
            file: laterFile,
            field: "body",
            message: `body overlaps ${earlierFile} (${Math.round(sim * 100)}% shared ${d.shingleSize}-word sequences)`,
            hint: "Differentiate the post: new data, a different angle, or merge it into the existing post.",
            related: [earlierFile],
          });
        }

        const titleSim = jaccard(tt[i]!, tt[j]!);
        if (titleSim >= d.titleSimilarityWarn) {
          emit({
            ruleId: "duplication/similar-title",
            severity: "warning",
            file: laterFile,
            field: "title",
            message: `title is ${Math.round(titleSim * 100)}% similar to the title of ${earlierFile}: "${later.title}" vs "${earlier.title}"`,
            hint: "Two posts competing for the same query cannibalise each other. Retitle with the distinct angle or merge the posts.",
            related: [earlierFile],
          });
        } else if (
          later.companies[0] === earlier.companies[0] &&
          later.type === earlier.type &&
          titleSim >= d.titleCompanySimilarity &&
          Math.abs(dayMs(later.publishedAt) - dayMs(earlier.publishedAt)) <= d.cannibalDays * DAY
        ) {
          emit({
            ruleId: "duplication/cannibalisation",
            severity: "warning",
            file: laterFile,
            field: "title",
            message: `same primary company (${later.companies[0]}), type (${later.type}) and a similar title as ${earlierFile} within ${d.cannibalDays} days`,
            hint: "Check that this post answers a different question than the earlier one; otherwise update the earlier post instead of publishing a new one.",
            related: [earlierFile],
          });
        }
      }
    }
  }

  // Identical description / seoTitle across posts (a translation pair legitimately differs, so it is not exempt).
  for (const field of ["description", "seoTitle"] as const) {
    const seen = new Map<string, Post>();
    for (const p of [...world.posts].sort((a, b) => -newerFirst(a, b))) {
      const raw = p[field];
      if (!raw) continue;
      const key = normText(raw);
      const prev = seen.get(key);
      if (!prev) {
        seen.set(key, p);
        continue;
      }
      emit({
        ruleId: `duplication/identical-${field === "description" ? "description" : "seo-title"}`,
        severity: "error",
        file: world.fileOfPost(p),
        field,
        message: `${field} is identical to the ${field} of ${world.fileOfPost(prev)}`,
        hint: `Every post needs its own ${field}; write one that says what this post establishes that the other does not.`,
        related: [world.fileOfPost(prev)],
      });
    }
  }
}
