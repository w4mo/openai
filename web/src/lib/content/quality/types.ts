import type { Comparison, Company, Model, Topic } from "../schemas";
import type { Post } from "../repository";
import type { QualityConfig } from "./config";
import type { BodyAnalysis } from "./analyze";

export type Severity = "error" | "warning";

/** One finding. Structurally a `ContentIssue` (file/field/line/message/severity) plus rule id and fix hint. */
export interface QualityIssue {
  ruleId: string;
  severity: Severity;
  /** Path relative to cwd, like every other content issue. */
  file: string;
  line?: number;
  field?: string;
  message: string;
  /** Written for an LLM author: what to change. */
  hint: string;
  /** Other files involved (cross-file rules); used by `--changed`. */
  related?: string[];
}

/** Returns the resolved root-relative internal link targets of a post (existing pages only). */
export type ResolveInternalLinks = (post: Post) => string[];

export interface World {
  config: QualityConfig;
  now: number;
  root: string;
  posts: Post[];
  companies: Company[];
  models: Model[];
  topics: Topic[];
  comparisons: Comparison[];
  companyById: Map<string, Company>;
  modelById: Map<string, Model>;
  fileOfPost(post: Post): string;
  fileOfModel(id: string): string;
  fileOfCompany(id: string): string;
  fileOfTopic(slug: string): string;
  fileOfComparison(id: string): string;
  analysis(post: Post): BodyAnalysis;
  resolveInternalLinks: ResolveInternalLinks;
}

export interface PostCtx {
  post: Post;
  file: string;
  a: BodyAnalysis;
  world: World;
  cfg: QualityConfig;
  /** Records an issue against this post's file. `line` is a file line (already offset by the frontmatter). */
  report(issue: Omit<QualityIssue, "file">): void;
}
