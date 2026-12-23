import { z } from "zod";
import { LANGS, RESERVED_ROOT_SLUGS } from "./config";
import { isFutureDate } from "../site-dates";

/* -------------------------------------------------------------------------- */
/* Primitives                                                                 */
/* -------------------------------------------------------------------------- */

export const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Lowercase ASCII kebab-case (Turkish slugs must be transliterated: ş→s, ı→i, ...). */
export const slugSchema = z
  .string()
  .normalize("NFC")
  .max(100, "must be at most 100 characters")
  .regex(KEBAB_CASE, "must be lowercase ASCII kebab-case (a-z, 0-9, single hyphens)");

const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** `YYYY-MM-DD` or a full ISO 8601 date-time with `Z` or an offset. */
export const isoDateSchema = z.string().refine(
  (value) => {
    const m = ISO_DATE.exec(value);
    if (!m) return false;
    const [, y, mo, d] = m;
    const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
    return (
      date.getUTCFullYear() === Number(y) &&
      date.getUTCMonth() === Number(mo) - 1 &&
      date.getUTCDate() === Number(d) &&
      !Number.isNaN(Date.parse(value))
    );
  },
  { message: "must be an ISO date (YYYY-MM-DD or YYYY-MM-DDTHH:mm[:ss]Z/±HH:mm)" },
);

export const httpsUrlSchema = z
  .string()
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && url.hostname.includes(".");
      } catch {
        return false;
      }
    },
    { message: "must be an absolute https:// URL" },
  );

/**
 * Text fields are NFC-normalised before any length check: Turkish text pasted from macOS (file names,
 * Finder) arrives decomposed (`ş` as `s` + U+0327), which would count as two characters and never
 * match the composed spelling used elsewhere (auto-linker, duplicate detection, entity names).
 */
const nonEmpty = (max: number) =>
  z.string().normalize("NFC").trim().min(1, "must not be empty").max(max, `must be at most ${max} characters`);

export const localizedSchema = (max: number) =>
  z.strictObject({ en: nonEmpty(max), tr: nonEmpty(max) });

export type Localized = { en: string; tr: string };

export const langSchema = z.enum(LANGS);


/* -------------------------------------------------------------------------- */
/* Post frontmatter                                                           */
/* -------------------------------------------------------------------------- */

export const POST_TYPES = [
  "analysis",
  "benchmark",
  "guide",
  "comparison",
  "explainer",
  "timeline",
] as const;

export const TITLE_RECOMMENDED_MAX = 70;
export const TITLE_HARD_MAX = 110;
/** `seoTitle` (used for `<title>` only) must fit a search result on its own. */
export const SEO_TITLE_MAX = 60;
/** Descriptions are also the meta description; longer ones (up to the hard 170) get a content:check warning. */
export const DESCRIPTION_RECOMMENDED_MAX = 160;

export const sourceSchema = z.strictObject({
  title: nonEmpty(300),
  url: httpsUrlSchema,
  publisher: nonEmpty(120).optional(),
  retrievedAt: isoDateSchema,
});

const uniqueList = <T extends z.ZodType<string>>(item: T) =>
  z.array(item).refine((list) => new Set(list).size === list.length, {
    message: "must not contain duplicates",
  });

const FUTURE_MESSAGE = "must not be in the future (after today in Europe/Istanbul)";

export interface PostSchemaOptions {
  /** Clock used for the "not in the future" rule. Defaults to `Date.now`. */
  now?: () => number;
}

export function createPostFrontmatterSchema(options: PostSchemaOptions = {}) {
  const now = options.now ?? Date.now;
  return z
    .strictObject({
      title: nonEmpty(TITLE_HARD_MAX),
      /** Optional shorter title for `<title>` only; the page's h1 keeps `title`. */
      seoTitle: nonEmpty(SEO_TITLE_MAX).optional(),
      description: z
        .string()
        .normalize("NFC")
        .trim()
        .min(50, "must be at least 50 characters")
        .max(170, "must be at most 170 characters"),
      lang: langSchema,
      translationKey: slugSchema,
      type: z.enum(POST_TYPES),
      publishedAt: isoDateSchema,
      updatedAt: isoDateSchema,
      companies: uniqueList(slugSchema).min(1, "must list at least 1 company id"),
      models: uniqueList(slugSchema).default([]),
      topics: uniqueList(slugSchema)
        .min(1, "must list at least 1 topic")
        .max(5, "must list at most 5 topics"),
      summary: z
        .array(nonEmpty(240))
        .min(2, "must have at least 2 items")
        .max(4, "must have at most 4 items"),
      sources: z.array(sourceSchema).min(2, "must list at least 2 sources"),
      draft: z.boolean().default(false),
    })
    .superRefine((fm, ctx) => {
      const published = Date.parse(fm.publishedAt);
      const updated = Date.parse(fm.updatedAt);
      // Content dates are Europe/Istanbul days (lib/site-dates.ts): nothing dated after today there.
      const at = now();
      if (isFutureDate(fm.publishedAt, at)) {
        ctx.addIssue({ code: "custom", path: ["publishedAt"], message: FUTURE_MESSAGE });
      }
      if (isFutureDate(fm.updatedAt, at)) {
        ctx.addIssue({ code: "custom", path: ["updatedAt"], message: FUTURE_MESSAGE });
      }
      if (updated < published) {
        ctx.addIssue({
          code: "custom",
          path: ["updatedAt"],
          message: "must be on or after publishedAt",
        });
      }
    });
}

export const postFrontmatterSchema = createPostFrontmatterSchema();

/** Parsed frontmatter (defaults applied). */
export type PostFrontmatter = z.output<typeof postFrontmatterSchema>;
/** Frontmatter as written in the file. */
export type PostFrontmatterInput = z.input<typeof postFrontmatterSchema>;
export type PostType = (typeof POST_TYPES)[number];
export type PostSource = z.output<typeof sourceSchema>;

/* -------------------------------------------------------------------------- */
/* Company hub overview frontmatter (`hubs/{lang}/{companyId}.mdx`)            */
/* -------------------------------------------------------------------------- */

/**
 * A long-form overview of one company, rendered on its company page between
 * the lead and the models table. Optional per company and per language.
 * Same discipline as posts: strict keys, NFC text, ISO dates not in the
 * future, at least two dated sources; the body passes the same MDX safety
 * rules, internal-link validation and (adapted) quality gate.
 */
export function createHubFrontmatterSchema(options: PostSchemaOptions = {}) {
  const now = options.now ?? Date.now;
  return z
    .strictObject({
      lang: langSchema,
      /** Company id; must equal the file name. */
      company: slugSchema,
      /** Date the overview was last checked against its sources; drives the page's dateModified/lastmod. */
      updatedAt: isoDateSchema,
      /** Meta description of the company page while the hub exists. */
      description: z
        .string()
        .normalize("NFC")
        .trim()
        .min(50, "must be at least 50 characters")
        .max(170, "must be at most 170 characters"),
      /** "The short version" box. */
      summary: z
        .array(nonEmpty(240))
        .min(2, "must have at least 2 items")
        .max(5, "must have at most 5 items"),
      sources: z.array(sourceSchema).min(2, "must list at least 2 sources"),
      draft: z.boolean().default(false),
    })
    .superRefine((fm, ctx) => {
      if (isFutureDate(fm.updatedAt, now())) {
        ctx.addIssue({ code: "custom", path: ["updatedAt"], message: FUTURE_MESSAGE });
      }
    });
}

export const hubFrontmatterSchema = createHubFrontmatterSchema();
export type HubFrontmatter = z.output<typeof hubFrontmatterSchema>;

/* -------------------------------------------------------------------------- */
/* Entities                                                                   */
/* -------------------------------------------------------------------------- */

/** Bare lowercase hostname (`example.com`): no scheme, path, port or `www.`. Subdomains are implied. */
export const domainSchema = z
  .string()
  .regex(
    /^(?=.{4,253}$)(?!www\.)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/,
    "must be a bare lowercase domain like `example.com` (no scheme, path, port or www.)",
  );
/**
 * Other spellings of an entity's name that the automatic linker may match
 * in a post that lists the entity in its frontmatter (e.g. "GPT-6.3" for
 * "GPT-6.3 Astra"). Exact, case-sensitive text; the name itself is always
 * matched. Clashes between entities are rejected by the content check.
 */
export const aliasesSchema = z
  .array(nonEmpty(80))
  .max(10, "must list at most 10 aliases")
  .refine((list) => new Set(list).size === list.length, { message: "must not contain duplicates" })
  .default([]);

export const companySchema = z.strictObject({
  id: slugSchema,
  slug: slugSchema.refine(
    (slug) => !(RESERVED_ROOT_SLUGS as readonly string[]).includes(slug),
    { message: "is a reserved route segment (company pages live at /{slug})" },
  ),
  name: nonEmpty(80),
  aliases: aliasesSchema,
  tagline: localizedSchema(140),
  description: localizedSchema(1200),
  website: httpsUrlSchema,
  foundedYear: z
    .number()
    .int()
    .min(1800)
    .refine((y) => y <= new Date().getUTCFullYear(), { message: "must not be in the future" })
    .optional(),
  headquarters: nonEmpty(120).optional(),
  /**
   * Domains whose pages count as the company's own (primary) sources, subdomains included.
   * Defaults to the `website` host without `www.`. The content quality gate uses it to check
   * that posts cite the company's own pages and that model pricing links to an official page.
   */
  officialDomains: uniqueList(domainSchema).min(1, "must list at least 1 domain").optional(),
});
export type Company = z.output<typeof companySchema>;

export const MODEL_STATUSES = ["current", "deprecated", "retired", "announced"] as const;
export const MODALITIES = ["text", "image", "audio", "video"] as const;

const pricePerMTok = z.number().nonnegative("must be >= 0").finite();

export const pricingSchema = z.strictObject({
  inputPerMTok: pricePerMTok,
  outputPerMTok: pricePerMTok,
  currency: z.literal("USD"),
  asOf: isoDateSchema,
  sourceUrl: httpsUrlSchema,
});
export type ModelPricing = z.output<typeof pricingSchema>;

export const priceHistoryEntrySchema = z.strictObject({
  date: isoDateSchema,
  inputPerMTok: pricePerMTok,
  outputPerMTok: pricePerMTok,
  sourceUrl: httpsUrlSchema,
});
export type PriceHistoryEntry = z.output<typeof priceHistoryEntrySchema>;

/**
 * The replacement a vendor itself names for a retired or deprecated model (its deprecations page or
 * changelog). `sourceUrl` is that vendor page; it must be on the model's company's official domain.
 * Never inferred from names or dates; only recorded when the vendor says so and the target is tracked.
 */
export const replacedBySchema = z.strictObject({
  modelId: slugSchema,
  sourceUrl: httpsUrlSchema,
  note: localizedSchema(200).optional(),
});
export type ModelReplacedBy = z.output<typeof replacedBySchema>;

export const modelSchema = z
  .strictObject({
    id: slugSchema,
    slug: slugSchema,
    name: nonEmpty(80),
    aliases: aliasesSchema,
    companyId: slugSchema,
    status: z.enum(MODEL_STATUSES),
    releaseDate: isoDateSchema.optional(),
    retirementDate: isoDateSchema.optional(),
    contextWindowTokens: z.number().int().positive().optional(),
    modalities: uniqueList(z.enum(MODALITIES)).min(1, "must list at least 1 modality"),
    pricing: pricingSchema.optional(),
    priceHistory: z.array(priceHistoryEntrySchema).default([]),
    replacedBy: replacedBySchema.optional(),
    summary: localizedSchema(600),
  })
  .superRefine((m, ctx) => {
    if (m.releaseDate && m.retirementDate && Date.parse(m.retirementDate) < Date.parse(m.releaseDate)) {
      ctx.addIssue({
        code: "custom",
        path: ["retirementDate"],
        message: "must be on or after releaseDate",
      });
    }
    for (let i = 1; i < m.priceHistory.length; i++) {
      if (Date.parse(m.priceHistory[i].date) <= Date.parse(m.priceHistory[i - 1].date)) {
        ctx.addIssue({
          code: "custom",
          path: ["priceHistory", i, "date"],
          message: "priceHistory must be sorted by date, oldest first, without duplicate dates",
        });
      }
    }
  });
export type Model = z.output<typeof modelSchema>;
export type ModelStatus = (typeof MODEL_STATUSES)[number];
export type Modality = (typeof MODALITIES)[number];

export const topicSchema = z.strictObject({
  slug: slugSchema,
  name: localizedSchema(60),
  description: localizedSchema(300).optional(),
});
export type Topic = z.output<typeof topicSchema>;

/**
 * Comparison registry entry (`entities/comparisons/{id}.json`).
 * Only pairs listed here get a `/compare/{a}-vs-{b}/` page; nothing is generated
 * from all combinations. `id` must be the canonical slug of the pair (the two
 * entity *slugs* sorted and joined with `-vs-`, see `comparisonSlug`).
 */
export const COMPARISON_KINDS = ["companies", "models"] as const;
export type ComparisonKind = (typeof COMPARISON_KINDS)[number];

export const comparisonSchema = z
  .strictObject({
    id: slugSchema,
    kind: z.enum(COMPARISON_KINDS),
    /** Two company ids (kind `companies`) or two model ids (kind `models`). */
    items: z.tuple([slugSchema, slugSchema]),
    /**
     * Optional page title (h1 and `<title>`); views fall back to a generated
     * "A vs B: ..." title. Capped at the `<title>` limit because there is no
     * separate SEO title for comparisons.
     */
    title: localizedSchema(SEO_TITLE_MAX).optional(),
    intro: localizedSchema(1200),
  })
  .refine((c) => c.items[0] !== c.items[1], {
    path: ["items"],
    message: "must reference two different entities",
  });
export type Comparison = z.output<typeof comparisonSchema>;
