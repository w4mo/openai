/**
 * A small, read-only index of what the content tree already holds: post frontmatter and
 * entity names/prices. Topic selection uses it (coverage gaps, cannibalisation, whether a
 * topic touches tracked entity data) and the writer task lists it.
 *
 * Frontmatter is parsed with the site's own YAML parser and options, and a malformed file
 * never throws: a file it cannot read is skipped and named in `problems`. Everything here is data written by earlier model runs
 * and must reach a model only inside an untrusted-data block.
 */
import fs from "node:fs";
import path from "node:path";
import { readFrontmatter } from "../util/frontmatter.js";

export interface IndexedPost {
  /** Repo-relative path, e.g. content/posts/en/foo.mdx. */
  path: string;
  lang: "en" | "tr";
  slug: string;
  translationKey: string;
  title: string;
  type: string;
  companies: string[];
  models: string[];
  topics: string[];
  publishedAt: string;
  updatedAt: string;
  sourceUrls: string[];
}

export interface IndexedModel {
  path: string;
  id: string;
  name: string;
  aliases: string[];
  companyId: string;
  status: string;
  pricing: { inputPerMTok: number; outputPerMTok: number; asOf: string; sourceUrl: string } | null;
}

export interface IndexedCompany {
  path: string;
  id: string;
  name: string;
  aliases: string[];
  officialDomains: string[];
}

/** A company hub overview (content/hubs/{lang}/{company}.mdx). */
export interface IndexedHub {
  path: string;
  lang: "en" | "tr";
  company: string;
  updatedAt: string;
  sourceUrls: string[];
}

export interface IndexedTopic {
  slug: string;
  name: string;
}

export interface ContentIndex {
  posts: IndexedPost[];
  models: IndexedModel[];
  companies: IndexedCompany[];
  topics: IndexedTopic[];
  /** Company hub overviews (absent in hand-built test indexes: treated as none). */
  hubs?: IndexedHub[];
  problems: string[];
}

export const EMPTY_INDEX: ContentIndex = { posts: [], models: [], companies: [], topics: [], problems: [] };

type Yaml = string | number | boolean | null | Yaml[] | { [k: string]: Yaml };

/**
 * Parses a file's frontmatter exactly as the site does (util/frontmatter.ts: the `yaml`
 * package, YAML 1.2 core schema, strict). Null when there is none or the site would refuse it.
 */
export function parseFrontmatter(text: string): Record<string, Yaml> | null {
  return (readFrontmatter(text)?.data as Record<string, Yaml> | undefined) ?? null;
}

const str = (v: Yaml | undefined): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const strList = (v: Yaml | undefined): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function listFiles(dir: string, ext: string): string[] {
  let out: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(listFiles(p, ext));
    else if (e.isFile() && e.name.endsWith(ext)) out.push(p);
  }
  return out.sort();
}

const json = (file: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const s = (v: unknown): string => (typeof v === "string" ? v : "");
const sl = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Reads the index from `<repoDir>/content`. */
export function readContentIndex(repoDir: string): ContentIndex {
  const root = path.join(repoDir, "content");
  const rel = (p: string) => path.relative(repoDir, p).split(path.sep).join("/");
  const idx: ContentIndex = { posts: [], models: [], companies: [], topics: [], hubs: [], problems: [] };

  for (const file of listFiles(path.join(root, "posts"), ".mdx")) {
    const r = rel(file);
    const m = /^content\/posts\/(en|tr)\/([^/]+)\.mdx$/.exec(r);
    if (!m) continue;
    const fm = parseFrontmatter(fs.readFileSync(file, "utf8"));
    if (!fm) {
      idx.problems.push(`${r}: no frontmatter`);
      continue;
    }
    const sources = Array.isArray(fm.sources) ? fm.sources : [];
    idx.posts.push({
      path: r,
      lang: m[1] as "en" | "tr",
      slug: m[2]!,
      translationKey: str(fm.translationKey) || m[2]!,
      title: str(fm.title),
      type: str(fm.type),
      companies: strList(fm.companies),
      models: strList(fm.models),
      topics: strList(fm.topics),
      publishedAt: str(fm.publishedAt),
      updatedAt: str(fm.updatedAt),
      sourceUrls: sources.map((x) => (x && typeof x === "object" && !Array.isArray(x) ? str((x as Record<string, Yaml>).url) : "")).filter(Boolean),
    });
  }

  for (const file of listFiles(path.join(root, "hubs"), ".mdx")) {
    const r = rel(file);
    const m = /^content\/hubs\/(en|tr)\/([a-z0-9-]+)\.mdx$/.exec(r);
    if (!m) continue;
    const fm = parseFrontmatter(fs.readFileSync(file, "utf8"));
    if (!fm) {
      idx.problems.push(`${r}: no frontmatter`);
      continue;
    }
    const sources = Array.isArray(fm.sources) ? fm.sources : [];
    idx.hubs!.push({
      path: r,
      lang: m[1] as "en" | "tr",
      company: m[2]!,
      updatedAt: str(fm.updatedAt),
      sourceUrls: sources.map((x) => (x && typeof x === "object" && !Array.isArray(x) ? str((x as Record<string, Yaml>).url) : "")).filter(Boolean),
    });
  }

  for (const file of listFiles(path.join(root, "entities", "models"), ".json")) {
    const o = json(file);
    if (!o) {
      idx.problems.push(`${rel(file)}: not a JSON object`);
      continue;
    }
    const p = o.pricing as Record<string, unknown> | undefined;
    idx.models.push({
      path: rel(file),
      id: s(o.id),
      name: s(o.name),
      aliases: sl(o.aliases),
      companyId: s(o.companyId),
      status: s(o.status),
      pricing:
        p && typeof p.inputPerMTok === "number" && typeof p.outputPerMTok === "number"
          ? { inputPerMTok: p.inputPerMTok, outputPerMTok: p.outputPerMTok, asOf: s(p.asOf), sourceUrl: s(p.sourceUrl) }
          : null,
    });
  }

  for (const file of listFiles(path.join(root, "entities", "companies"), ".json")) {
    const o = json(file);
    if (!o) {
      idx.problems.push(`${rel(file)}: not a JSON object`);
      continue;
    }
    let domains = sl(o.officialDomains);
    if (domains.length === 0) {
      try {
        domains = [new URL(s(o.website)).hostname.replace(/^www\./, "")];
      } catch {
        domains = [];
      }
    }
    idx.companies.push({ path: rel(file), id: s(o.id), name: s(o.name), aliases: sl(o.aliases), officialDomains: domains });
  }

  for (const file of listFiles(path.join(root, "entities", "topics"), ".json")) {
    const o = json(file);
    if (!o) continue;
    const name = o.name as Record<string, unknown> | undefined;
    idx.topics.push({ slug: s(o.slug), name: s(name?.en) });
  }
  return idx;
}

/** Every domain the index treats as official (company official domains). */
export function officialDomains(idx: ContentIndex): string[] {
  return [...new Set(idx.companies.flatMap((c) => c.officialDomains))].sort();
}
