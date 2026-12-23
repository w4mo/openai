/**
 * Crawlers that fetch pages to answer questions, ground AI answers with
 * citations, or act on a user's behalf. This site wants to be cited, so each
 * is allowed explicitly: an explicit group survives if the catch-all is ever
 * tightened, and documents the intent.
 */
export const AI_SEARCH_CRAWLERS = [
  "OAI-SearchBot",
  "ChatGPT-User",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Perplexity-User",
  "DuckAssistBot",
  "MistralAI-User",
] as const;

/** Crawlers that collect content for model training or corpora. Also allowed: public, attributed reference material. */
export const AI_TRAINING_CRAWLERS = [
  "GPTBot",
  "ClaudeBot",
  "Google-Extended",
  "Applebot-Extended",
  "CCBot",
  "Meta-ExternalAgent",
  "Amazonbot",
] as const;

export function buildRobotsTxt(origin: string): string {
  const group = (agents: readonly string[]) => `${agents.map((a) => `User-agent: ${a}`).join("\n")}\nAllow: /\n`;
  return `# Model Ledger welcomes search engines and AI search and answer crawlers.
# An index for language models is at ${origin}/llms.txt

User-agent: *
Allow: /

# AI search and user-triggered fetchers (we want to be cited)
${group(AI_SEARCH_CRAWLERS)}
# AI training and corpus crawlers
${group(AI_TRAINING_CRAWLERS)}
# /sitemap.xml is the one sitemap URL: a plain urlset now, a sitemap index (chunks under /sitemaps/)
# once the site passes 50,000 URLs.
Sitemap: ${origin}/sitemap.xml
`;
}
