import type { Lang } from "@/lib/content/langs";
import type { Modality, ModelStatus, PostType } from "@/lib/content/schemas";
import { firstInRange, firstWithin, META_DESCRIPTION_MAX, META_DESCRIPTION_MIN, META_TITLE_MAX } from "./fit";

/**
 * UI strings. `en` defines the shape; `tr` is typed as `Dictionary`, so a
 * missing or extra key in either language is a compile error.
 *
 * Plain strings where possible; functions only where a value is interpolated
 * (counts, dates). Content text (titles, entity names) never lives here.
 */
const en = {
  siteName: "Model Ledger",
  siteDescription:
    "Independent analysis of AI models, prices and releases, in English and Turkish. Every claim links to its source.",
  /** Native name of each language, used on the switcher (always in that language). */
  langNativeName: { en: "English", tr: "Türkçe" } satisfies Record<Lang, string>,

  nav: {
    label: "Primary",
    skip: "Skip to content",
    models: "Models",
    compare: "Compare",
    pricing: "Pricing",
    about: "About",
    methodology: "How we work",
    corrections: "Corrections",
  },

  footer: {
    notice: "Written by AI, run by a human publisher. Every claim links to its source.",
    disclaimer: "Independent publication, not affiliated with OpenAI.",
    navLabel: "Footer",
    rss: "RSS feed",
  },

  breadcrumb: { label: "Breadcrumb", home: "Home" },

  tabs: { label: "Topics", latest: "Latest" },

  home: {
    /** Visible h1 of the home page (page 1); also its JSON-LD WebPage name. */
    heading: "Independent analysis of OpenAI and other AI labs",
    /** Lead under the h1: what the site is, and that it is not OpenAI's. */
    lead:
      "Model guides, API prices checked against each company's official pages, and comparisons between labs. Model Ledger is an independent publication and is not affiliated with OpenAI.",
    introLinksLabel: "Starting points",
    introLinks: { hub: (name: string) => `${name} overview`, pricing: "API prices", models: "All models" },
    startHere: "Start here",
    latestPrices: "Latest prices",
    perMTok: "input, per 1M tokens",
    allPricing: "All prices",
    /** `<title>` base of feed pages 2+ ("Latest AI analysis (page 2) | Model Ledger"). */
    pagedTitle: "Latest AI analysis",
    /** Visually hidden h1 of feed pages 2+. */
    pagedHeading: (n: number) => `Latest AI analysis, page ${n}`,
    archiveLink: "Browse every article by month",
  },

  sidebar: {
    label: "Sidebar",
    topics: "Topics",
  },

  /** Numbered page links under paginated post lists. */
  pagination: {
    label: "Pagination",
    previous: "Previous page",
    next: "Next page",
    page: (n: number) => `Page ${n}`,
    /** Summary of the disclosure that lists every page. */
    allPages: (count: number) => `All ${count} pages`,
    /**
     * Meta description of page 2+: [lead, long middle, short middle, tail];
     * the longest combination that fits is used (views/shared/pagination.tsx).
     */
    description: (d: { subject: string | null; from: number; to: number; total: number }) => [
      d.subject
        ? `Articles ${d.from} to ${d.to} of ${d.total} about ${d.subject}, newest first.`
        : `Articles ${d.from} to ${d.to} of ${d.total} from Model Ledger, newest first.`,
      "Independent analysis of AI models and API prices from OpenAI, Anthropic, Google and others.",
      "Independent analysis of AI models and API prices.",
      "Every claim links to its source.",
    ],
  },

  /** The article archive at /blog/. */
  blog: {
    title: "All articles",
    crumb: "Articles",
    intro: (count: number) =>
      count === 1
        ? "Our one article so far, with its date and company."
        : `All ${count} articles we have published, newest first and grouped by month, each with its date and company.`,
    description: (count: number) => [
      `All ${count === 1 ? "1 article" : `${count} articles`} from Model Ledger, newest first and grouped by month.`,
      "Independent analysis of AI models and API prices from OpenAI, Anthropic and Google.",
      "Every claim links to its source.",
    ],
    empty: "No articles yet.",
  },

  post: {
    minRead: (minutes: string) => `${minutes} min read`,
    sources: (count: number) => (count === 1 ? "1 source" : `${count} sources`),
    updated: (date: string) => `Updated ${date}`,
    shortVersion: "The short version",
    sourcesHeading: "Sources",
    retrieved: (date: string) => `retrieved ${date}`,
    keepReading: "Keep reading",
    topicsLabel: "Topics",
    tableLabel: "Table",
    codeLabel: "Code block",
    /** Strip of the companies and models the article covers. */
    inThisArticle: "Covered in this article",
    adjacentLabel: "More articles",
    olderArticle: "Previous article",
    newerArticle: "Next article",
  },

  postType: {
    analysis: "Analysis",
    benchmark: "Benchmark",
    guide: "Guide",
    comparison: "Comparison",
    explainer: "Explainer",
    timeline: "Timeline",
  } satisfies Record<PostType, string>,

  modelStatus: {
    current: "Current",
    deprecated: "Deprecated",
    retired: "Retired",
    announced: "Announced",
  } satisfies Record<ModelStatus, string>,

  /** Company page (task 1.7). */
  company: {
    metaTitle: (name: string) => [`${name}: models, API prices and analysis`, `${name}: models and API prices`, name],
    /** Meta description sentences, most important first; the view keeps as many as fit. */
    metaDescription: (d: { name: string; models: number; priced: boolean; priceRange: string | null; articles: number }) => [
      d.models === 0
        ? `Independent guide to ${d.name}: analysis, models and API prices.`
        : `Independent guide to ${d.name}: ${d.models === 1 ? "1 model" : `${d.models} models`} tracked, with ${d.priced ? "API prices, context windows and status" : "context windows and status"}.`,
      d.priceRange ? `Input price per million tokens: ${d.priceRange}.` : null,
      d.articles > 0 ? (d.articles === 1 ? "Plus 1 sourced article." : `Plus ${d.articles} sourced articles.`) : null,
      "Every figure links to its official source.",
    ],
    /** "from $0.10 to $8.00" or, for one price, "$4.00". */
    priceRange: (min: string, max: string) => (min === max ? min : `from ${min} to ${max}`),
    founded: "Founded",
    headquarters: "Headquarters",
    website: "Website",
    modelsTracked: "Models tracked",
    modelsHeading: (name: string) => `${name} models`,
    modelsIntro: (name: string, count: number) =>
      count === 1 ? `We track 1 ${name} model.` : `We track ${count} ${name} models.`,
    priceIntro: (min: string, max: string) =>
      min === max
        ? `Its input price is ${min} per million tokens.`
        : `Input prices range from ${min} to ${max} per million tokens.`,
    noModels: "We do not track any models from this company yet.",
    tableCaption: (name: string) =>
      `${name} models with status, context window and API price in US dollars per million tokens, from the official pricing page on the date shown.`,
    analysisHeading: "Latest analysis",
    noAnalysis: "No analysis about this company yet.",
    compareHeading: (name: string) => `Compare ${name}`,
    seeAlso: "See also",
    allModels: "All AI models we track",
    allPrices: "AI API prices side by side",
    otherCompanies: "Other AI companies we track",
    /** `<title>` base and h1 of the company's article pages 2+. */
    pagedTitle: (name: string) => `${name} analysis`,
    pagedHeading: (name: string, n: number) => `${name} analysis, page ${n}`,
    /** Link from a continuation page back to the hub (page 1). */
    backToHub: (name: string) => `${name} overview: models, prices and comparisons`,
    /** Hub overview (content/hubs/en/{company}.mdx). */
    overviewLabel: (name: string) => `${name} overview`,
    onThisPage: "On this page",
    timelineHeading: (name: string) => `${name} model release timeline`,
    timelineIntro: (name: string) =>
      `Release dates of the ${name} models we track, newest first, as stated on the company's own pages.`,
    priceHistoryHeading: "API price changes",
    priceHistoryCaption: (name: string) =>
      `Recorded API price changes of ${name} models, newest first, in US dollars per million tokens, each from the official page linked.`,
    priceHistoryModel: "Model",
    lastUpdated: (date: string) => `Last updated ${date}`,
    lastUpdatedNote: "Facts in this overview were checked against the sources below on the dates shown.",
    overviewSources: "Sources for this overview",
  },

  /** Models index (task 1.7). */
  modelsIndex: {
    title: "AI models",
    metaTitle: "AI models: API prices and context windows",
    metaDescription: (d: { models: number; companies: number }) => [
      `${d.models} AI models from ${d.companies} companies, current ones first and retired ones last.`,
      "Status, context window and API price per million tokens, each with its source.",
      "Status, context window and API price for each.",
    ],
    intro: (models: number, companies: number) =>
      `Every AI model we track, grouped by company: ${models === 1 ? "1 model" : `${models} models`} from ${companies === 1 ? "1 company" : `${companies} companies`}. Prices are in US dollars per million tokens, taken from each company's official pricing page on the date shown.`,
    empty: "No models yet.",
  },

  /** Model page (task 1.7) and shared model-table labels. */
  model: {
    metaTitle: (name: string, company: string, priced: boolean) =>
      priced
        ? [`${name} (${company}): API pricing and specs`, `${name}: API pricing and specs`, `${name} pricing`, name]
        : [`${name} (${company}): specs and context window`, `${name}: specs and context window`, `${name} specs`, name],
    metaDescription: (d: {
      name: string;
      company: string;
      input: string | null;
      output: string | null;
      asOf: string | null;
      context: string | null;
      released: string | null;
      articles: number;
    }) => [
      d.input && d.output && d.asOf
        ? `${d.name} by ${d.company}: API price ${d.input} input and ${d.output} output per million tokens, as of ${d.asOf}.`
        : `${d.name} by ${d.company}: specifications, status and official sources.`,
      d.context ? `Context window: ${d.context} tokens.` : null,
      d.released ? `Released ${d.released}.` : null,
      d.articles > 0 ? (d.articles === 1 ? "1 sourced article." : `${d.articles} sourced articles.`) : null,
      `With links to other ${d.company} models.`,
    ],
    specsHeading: "Specifications",
    company: "Company",
    status: "Status",
    releaseDate: "Release date",
    retirementDate: "Retirement date",
    contextWindow: "Context window",
    contextTokens: (n: string) => `${n} tokens`,
    modalities: "Modalities",
    modality: { text: "Text", image: "Image", audio: "Audio", video: "Video" } satisfies Record<Modality, string>,
    pricingHeading: "API pricing",
    input: "Input",
    output: "Output",
    perMTok: (price: string) => `${price} per 1M tokens`,
    asOf: "Price as of",
    source: "Source",
    sourceLink: (company: string) => `${company} official pricing page`,
    noPricing:
      "No official price is recorded for this model yet. We publish a price only after reading it on the company's own pricing page.",
    historyHeading: "Price history",
    historyCaption: (name: string) => `${name} API price changes, oldest first, in US dollars per million tokens.`,
    historyDate: "Date",
    analysisHeading: "Analysis mentioning this model",
    compareHeading: (name: string) => `Compare ${name}`,
    siblingsHeading: (company: string) => `Other models from ${company}`,
    siblingsCaption: (company: string) =>
      `Other ${company} models with status, context window and API price in US dollars per million tokens.`,
    companyLink: (company: string) => `All ${company} models, prices and analysis`,
    allModels: "All AI models we track",
    pricingLink: "Compare API prices across every tracked model",
    seeAlso: "See also",
    coverageNote:
      "We have not published analysis of this model yet and have recorded only part of its official data. This page lists what we have so far, and grows as we cover the model.",
    /** Model-table column header for the context window (values are token counts). */
    contextColumn: "Context (tokens)",
    /** Screen-reader text for an em dash in tables and lists. */
    notRecorded: "Not recorded",
    /** Status cell with the shutdown / retirement date, e.g. "Retired 15 May 2026". */
    statusDated: {
      deprecated: (date: string) => `Deprecated, shutdown ${date}`,
      retired: (date: string) => `Retired ${date}`,
    },
    /** Line under the title of a deprecated or retired model (date optional). */
    lifecycleNote: {
      deprecated: (company: string, date: string | null) =>
        date
          ? `${company} has deprecated this model and plans to shut it down on ${date}.`
          : `${company} has deprecated this model.`,
      retired: (company: string, date: string | null) =>
        date ? `${company} retired this model on ${date}. It is no longer offered.` : `${company} has retired this model. It is no longer offered.`,
    },
    currentModelsLead: (company: string) => `Current ${company} models:`,
    /** "{lead}<model>{tail} (<source>)." The vendor's own statement of the replacement, linked to its page. */
    replacedByLead: (company: string) => `${company} lists `,
    replacedByTail: " as the replacement",
    replacedBySource: "source",
    replacesLabel: (company: string) => `Replaces (source: ${company}):`,
    noPricingRetired: "This model is no longer sold, so there is no current price. The recorded price changes are below.",
    previousModel: "Previous model",
    nextModel: "Next model",
    siblingsEarlierHeading: (company: string) => `Earlier ${company} models`,
    generationLabel: "Neighbouring releases",
  },

  /** Current versus earlier (deprecated, retired) model groups on the models index, company and pricing pages. */
  modelGroups: {
    current: "Current models",
    earlier: "Retired and deprecated",
    earlierIntro: (name: string, count: number) =>
      `${count === 1 ? "1 earlier" : `${count} earlier`} ${name} ${count === 1 ? "model" : "models"}. Prices shown are the last recorded price and the date it took effect.`,
    earlierCaption: (name: string) =>
      `Retired and deprecated ${name} models with status, context window and last recorded API price in US dollars per million tokens.`,
    jumpLabel: "Jump to a company",
    jumpCount: (name: string, current: number, earlier: number) => `${name}: ${current} current, ${earlier} earlier`,
  },

  pricingTable: {
    model: "Model",
    company: "Company",
    input: "Input / 1M tokens",
    output: "Output / 1M tokens",
    contextWindow: "Context window",
    status: "Status",
    asOf: "Price as of",
  },

  pricing: {
    intro:
      "Every model we track that has an official API price, side by side. Use it to compare what a million tokens of input and output cost, and how much context each model accepts.",
    tableCaption: "API prices of tracked models, sorted by company and then input price",
    asOfNote: (date: string) =>
      `Prices are in US dollars per million tokens, taken from each provider's official pricing page. Each row shows the date its price was last checked; the most recent is ${date}. Prices change, so confirm on the provider's page before you commit to a budget.`,
    unverifiedHeading: "Price not yet verified",
    unverifiedIntro: "These models have no verified official price on record yet.",
    unverifiedLabel: "Price not yet verified",
    tableCaptionCurrent: "Current API prices of tracked models, sorted by company, then status and input price",
    historyHeading: "Prices of retired and deprecated models",
    historyIntro: (count: number) =>
      `${count} models are no longer sold or are being phased out. Each shows the last price we recorded and the date it took effect; the full list of changes is on the model's page.`,
    historyCaption: "Last recorded API prices of retired and deprecated models, in US dollars per million tokens",
    historyDate: "Last price from",
    historyJump: "Jump to prices of retired and deprecated models",
    guideLead: "New to token pricing?",
    companiesHeading: "Prices by company",
    companiesIntro: "Each company page lists its models with prices, plus our analysis of them.",
  },

  compare: {
    indexIntro: "Side-by-side comparisons of companies and models. They state sourced facts only and do not pick a winner.",
    companiesBadge: "Companies",
    modelsBadge: "Models",
    missing: "\u2014",
    factsHeading: "Side by side",
    figuresHeading: "In figures",
    modelsCaption: (name: string) => `Models from ${name}, with context window and API prices`,
    specsCaption: (a: string, b: string) => `Specifications of ${a} and ${b}`,
    property: "Property",
    company: "Company",
    status: "Status",
    released: "Release date",
    contextWindow: "Context window",
    modalities: "Modalities",
    inputPrice: "Input price / 1M tokens",
    outputPrice: "Output price / 1M tokens",
    noModels: "No models recorded.",
    latestFrom: (name: string) => `Latest articles from ${name}`,
    noPosts: "No articles yet.",
    relatedBoth: "Articles that mention both",
    relatedEither: "Articles that mention either",
    pagesHeading: "Learn more",
    factsNote: "Figures come from each company's official pages. This page states facts and does not rank the two.",
    modality: { text: "Text", image: "Image", audio: "Audio", video: "Video" },
  },

  /** Figures (components/charts): captions, accessible titles and descriptions, data-table labels. */
  charts: {
    data: "Data",
    input: "Input",
    output: "Output",
    model: "Model",
    company: "Company",
    date: "Date",
    today: "Today",
    released: "Released",
    retirement: "Retirement",
    noRetirement: "Not announced",
    duration: "Time on sale",
    months: (n: number) => `${n} mo`,
    lowest: "Lowest",
    highest: "Highest",
    models: "Models",
    yes: "Yes",
    no: "No",
    source: "Source:",
    sources: "Sources:",
    tokens: "Context window (tokens)",
    logNote: " Log scale: each gridline is ten times the one before.",
    recorded: (date: string) => `Prices as recorded in our model data on ${date}, from each provider's published pricing.`,
    priceBars: {
      title: "API price per million tokens",
      caption: (measure: "both" | "input" | "output") =>
        measure === "both"
          ? "Standard API price in US dollars per million tokens: grey bar input, black bar output."
          : `Standard ${measure} price in US dollars per million tokens.`,
    },
    priceHistory: {
      title: (names: string) => `Price history of ${names}`,
      caption: (measure: "input" | "output") =>
        `${measure === "input" ? "Input" : "Output"} price in US dollars per million tokens at every recorded change; the line holds each price until the next change.`,
      shared: "All panels share one price scale; each spans its own model's dates.",
    },
    priceRanges: {
      title: "Price range of each company's current models",
      caption: (measure: "input" | "output") =>
        `${measure === "input" ? "Input" : "Output"} price per million tokens of every current model with a published price (one dot per model), cheapest to dearest.`,
      bothCaption: "Input (grey) and output (black) price per million tokens of every current model with a published price; one dot per model.",
      rowLabel: (company: string, measure: "input" | "output") => `${company}, ${measure}`,
    },
    contextScale: {
      title: "Context window size",
      caption: "Maximum context window in tokens; bar lengths are to scale.",
    },
    timeline: {
      title: (names: string) => `Release timeline: ${names}`,
      caption: (names: string) => `API release dates of the ${names} models we track, from the providers' announcements and changelogs.`,
    },
    lifespan: {
      title: (name: string) => `How long ${name} models stayed on sale`,
      caption: "Each bar runs from release to retirement; grey marks the time left before an announced retirement, the vertical rule is today.",
    },
    modality: {
      title: "Input modalities",
      caption: "Inputs each model accepts, according to its provider.",
    },
    position: {
      title: (model: string, company: string) => `${model} among ${company}'s current models`,
      caption: (model: string) => `Input price per million tokens, in US dollars, of the company's current models with a published price; the black bar is ${model}.`,
    },
    lineup: {
      title: (company: string) => `${company}'s current models by price`,
      caption: "Input (grey) and output (black) price per million tokens of the current models, in US dollars, ordered by input price.",
    },
    pricingOverview: {
      title: "Current input prices by company",
      caption: "Input price per million tokens, in US dollars, of every current model with a published price, ranked within each company on one shared scale. Exact figures are in the table below.",
      dataLink: "Data: the price table below",
    },
    desc: {
      ranked: (count: number, high: string, low: string) => `${count} values. Highest: ${high}. Lowest: ${low}.`,
      history: (name: string, first: string, last: string, changes: number) => `${name}: started at ${first}, last price ${last}, ${changes} changes.`,
      range: (name: string, count: number, low: string, high: string) => `${name}: ${count} models from ${low} to ${high}.`,
      timeline: (count: number, first: string, last: string) => `${count} releases between ${first} and ${last}.`,
      lifespan: (count: number, longest: string) => `${count} models. Longest on sale: ${longest}.`,
      modality: (count: number) => `Input modalities of ${count} models.`,
    },
  },

  topic: {
    otherTopics: "Other topics",
    pagedHeading: (name: string, n: number) => `${name}, page ${n}`,
  },

  pages: {
    home: {
      /** Full `<title>` (no template): what the site is, with the brand; never reads as OpenAI's own site. */
      title: "OpenAI and AI models: independent analysis | Model Ledger",
      description:
        "Independent analysis and data on models and API prices from OpenAI, Anthropic, Google and other AI labs, in English and Turkish. Not affiliated with OpenAI.",
      empty: "No articles yet.",
    },
    models: {
      description: "Every AI model we track, with its company, status, context window and current API price.",
    },
    compareIndex: {
      title: "Compare AI models and companies",
      /** Counts only: the text must not depend on how long any one comparison title is. */
      description: (d: { companies: number; models: number }) => {
        const count = d.companies + d.models;
        if (count === 0)
          return "Side-by-side comparisons of AI companies and models: sourced prices, context windows and release dates, with no winner declared. None are published yet.";
        const pairs = (n: number, what: string) => `${n} ${what} ${n === 1 ? "pair" : "pairs"}`;
        return firstInRange(
          [
            `${count === 1 ? "1 side-by-side comparison" : `${count} side-by-side comparisons`} of AI companies and models (${pairs(d.companies, "company")}, ${pairs(d.models, "model")}): sourced prices, context windows and release dates. No winner declared.`,
            `${count === 1 ? "1 comparison" : `${count} comparisons`} of AI companies and models (${pairs(d.companies, "company")}, ${pairs(d.models, "model")}): sourced prices, context windows and release dates. No winner declared.`,
          ],
          META_DESCRIPTION_MIN,
          META_DESCRIPTION_MAX,
        );
      },
      empty: "No comparisons have been published yet.",
    },
    compare: {
      /** Default page title (and h1) for a pair without a custom one: the most descriptive variant that fits 60 characters. */
      title: (a: string, b: string, kind: "companies" | "models") =>
        firstWithin(
          kind === "companies"
            ? [`${a} vs ${b}: models and API prices compared`, `${a} vs ${b}: models and API prices`, `${a} vs ${b}`]
            : [
                `${a} vs ${b}: prices, context windows and specs`,
                `${a} vs ${b}: prices and specs compared`,
                `${a} vs ${b}: prices and specs`,
                `${a} vs ${b}`,
              ],
          META_TITLE_MAX,
        ),
      description: (d: { a: string; b: string; kind: "companies" | "models"; aModels: number; bModels: number }) =>
        firstInRange(
          d.kind === "companies"
            ? [
                `${d.a} vs ${d.b}, side by side: ${d.aModels} and ${d.bModels} tracked models with API prices and context windows, plus the latest articles. Every figure is sourced.`,
                `${d.a} vs ${d.b}: ${d.aModels} and ${d.bModels} tracked models with API prices and context windows, plus the latest articles. Every figure is sourced.`,
                `${d.a} vs ${d.b}: ${d.aModels} and ${d.bModels} tracked models with API prices and context windows, plus the latest articles.`,
              ]
            : [
                `${d.a} vs ${d.b}, side by side: API price per million tokens, context window, modalities and release date, each figure linked to its official source.`,
                `${d.a} vs ${d.b}, side by side: API prices per million tokens, context window, modalities and release date, all from official sources.`,
                `${d.a} vs ${d.b}: API prices per million tokens, context window, modalities and release date, all from official sources.`,
              ],
          META_DESCRIPTION_MIN,
          META_DESCRIPTION_MAX,
        ),
    },
    pricing: {
      title: "AI API pricing",
      description: (d: { models: number; companies: number }) =>
        `API prices for ${d.models} AI models from ${d.companies} ${d.companies === 1 ? "company" : "companies"} in US dollars per million tokens, with context windows and the source and date of every price.`,
    },
    topic: {
      description: (name: string, count: number) =>
        `${count === 1 ? "1 article" : `${count} articles`} about ${name} from Model Ledger: independent analysis with every claim linked to its source and the date it was retrieved.`,
      empty: "No articles on this topic yet.",
    },
    notFound: {
      title: "Page not found",
      description: "This page does not exist or has moved.",
      body: "The page you are looking for does not exist or has moved.",
      backHome: "Go to the home page",
    },
  },
};

export type Dictionary = typeof en;

const tr: Dictionary = {
  siteName: "Model Ledger",
  siteDescription:
    "Yapay zekâ modelleri, fiyatları ve yeni sürümleri üzerine Türkçe ve İngilizce bağımsız analizler. Her bilgi kaynağına bağlanır.",
  langNativeName: { en: "English", tr: "Türkçe" },

  nav: {
    label: "Ana menü",
    skip: "İçeriğe geç",
    models: "Modeller",
    compare: "Karşılaştır",
    pricing: "Fiyatlar",
    about: "Hakkımızda",
    methodology: "Nasıl çalışıyoruz",
    corrections: "Düzeltmeler",
  },

  footer: {
    notice: "Yapay zekâ yazıyor, bir insan yayıncı yönetiyor. Her bilgi kaynağına bağlanır.",
    disclaimer: "Bağımsız bir yayındır, OpenAI ile bir bağlantısı yoktur.",
    navLabel: "Alt menü",
    rss: "RSS beslemesi",
  },

  breadcrumb: { label: "Sayfa konumu", home: "Ana sayfa" },

  tabs: { label: "Konular", latest: "En yeniler" },

  home: {
    heading: "OpenAI ve diğer yapay zekâ şirketleri üzerine bağımsız analizler",
    lead:
      "Model rehberleri, her şirketin resmi sayfalarıyla karşılaştırılarak kontrol edilen API fiyatları ve şirketler arası karşılaştırmalar. Model Ledger bağımsız bir yayındır, OpenAI ile bir bağlantısı yoktur.",
    introLinksLabel: "Başlangıç noktaları",
    introLinks: { hub: (name: string) => `${name} rehberi`, pricing: "API fiyatları", models: "Tüm modeller" },
    startHere: "Buradan başlayın",
    latestPrices: "Güncel fiyatlar",
    perMTok: "girdi, 1 milyon token başına",
    allPricing: "Tüm fiyatlar",
    pagedTitle: "Son yapay zekâ analizleri",
    pagedHeading: (n: number) => `Son yapay zekâ analizleri, sayfa ${n}`,
    archiveLink: "Tüm yazılara aylara göre göz atın",
  },

  sidebar: {
    label: "Yan menü",
    topics: "Konular",
  },

  pagination: {
    label: "Sayfalar",
    previous: "Önceki sayfa",
    next: "Sonraki sayfa",
    page: (n: number) => `Sayfa ${n}`,
    allPages: (count: number) => `Tüm sayfalar (${count})`,
    description: (d: { subject: string | null; from: number; to: number; total: number }) => [
      d.subject
        ? `${d.subject} hakkındaki ${d.total} yazıdan ${d.from}-${d.to} arası, en yeniden eskiye.`
        : `Model Ledger'daki ${d.total} yazıdan ${d.from}-${d.to} arası, en yeniden eskiye.`,
      "OpenAI, Anthropic, Google ve diğer şirketlerin yapay zekâ modelleri ve API fiyatları üzerine bağımsız analizler.",
      "Yapay zekâ modelleri ve API fiyatları üzerine bağımsız analizler.",
      "Her bilgi kaynağına bağlanır.",
    ],
  },

  blog: {
    title: "Tüm yazılar",
    crumb: "Yazılar",
    intro: (count: number) =>
      count === 1
        ? "Şimdiye kadar yayımladığımız tek yazı, tarihi ve ilgili şirketiyle."
        : `Yayımladığımız ${count} yazının tamamı: en yeniden eskiye, aylara göre gruplanmış, her biri tarihi ve ilgili şirketiyle.`,
    description: (count: number) => [
      `Model Ledger'daki ${count} yazının tamamı, en yeniden eskiye, aylara göre.`,
      "OpenAI, Anthropic ve Google modelleri ile API fiyatları üzerine bağımsız analizler.",
      "Her bilgi kaynağına bağlanır.",
    ],
    empty: "Henüz yazı yok.",
  },

  post: {
    minRead: (minutes: string) => `${minutes} dk okuma`,
    sources: (count: number) => `${count} kaynak`,
    updated: (date: string) => `Güncelleme: ${date}`,
    shortVersion: "Kısaca",
    sourcesHeading: "Kaynaklar",
    retrieved: (date: string) => `erişim: ${date}`,
    keepReading: "Bunlar da ilginizi çekebilir",
    topicsLabel: "Konular",
    tableLabel: "Tablo",
    codeLabel: "Kod bloğu",
    inThisArticle: "Bu yazıda ele alınanlar",
    adjacentLabel: "Diğer yazılar",
    olderArticle: "Önceki yazı",
    newerArticle: "Sonraki yazı",
  },

  postType: {
    analysis: "Analiz",
    benchmark: "Performans testi",
    guide: "Rehber",
    comparison: "Karşılaştırma",
    explainer: "Açıklayıcı",
    timeline: "Kronoloji",
  },

  modelStatus: {
    current: "Güncel",
    deprecated: "Kullanımdan kalkıyor",
    retired: "Kullanımdan kalktı",
    announced: "Duyuruldu",
  },

  company: {
    metaTitle: (name: string) => [`${name}: modeller, API fiyatları ve analizler`, `${name}: modeller ve API fiyatları`, name],
    metaDescription: (d: { name: string; models: number; priced: boolean; priceRange: string | null; articles: number }) => [
      d.models === 0
        ? `${d.name} hakkında bağımsız rehber: analizler, modeller ve API fiyatları.`
        : `${d.name} hakkında bağımsız rehber: takip ettiğimiz ${d.models} modelin ${d.priced ? "API fiyatları, bağlam pencereleri ve durumu" : "bağlam pencereleri ve durumu"}.`,
      d.priceRange ? `Milyon token başına girdi fiyatı: ${d.priceRange}.` : null,
      d.articles > 0 ? `Ayrıca kaynaklarıyla ${d.articles} analiz.` : null,
      "Her veri resmi kaynağına bağlanır.",
    ],
    priceRange: (min: string, max: string) => (min === max ? min : `${min} ile ${max} arasında`),
    founded: "Kuruluş",
    headquarters: "Merkez",
    website: "Web sitesi",
    modelsTracked: "Takip edilen model",
    modelsHeading: (name: string) => `${name} modelleri`,
    modelsIntro: (name: string, count: number) => `${count} ${name} modelini takip ediyoruz.`,
    priceIntro: (min: string, max: string) =>
      min === max
        ? `Girdi fiyatı milyon token başına ${min}.`
        : `Girdi fiyatları milyon token başına ${min} ile ${max} arasında değişiyor.`,
    noModels: "Bu şirketin henüz takip ettiğimiz bir modeli yok.",
    tableCaption: (name: string) =>
      `${name} modelleri: durum, bağlam penceresi ve milyon token başına ABD doları cinsinden API fiyatı. Fiyatlar, gösterilen tarihte resmi fiyat sayfasından alınmıştır.`,
    analysisHeading: "Son analizler",
    noAnalysis: "Bu şirket hakkında henüz analiz yok.",
    compareHeading: (name: string) => `${name} karşılaştırmaları`,
    seeAlso: "Ayrıca bakın",
    allModels: "Takip ettiğimiz tüm yapay zekâ modelleri",
    allPrices: "Yapay zekâ API fiyatları yan yana",
    otherCompanies: "Takip ettiğimiz diğer yapay zekâ şirketleri",
    pagedTitle: (name: string) => `${name} analizleri`,
    pagedHeading: (name: string, n: number) => `${name} analizleri, sayfa ${n}`,
    backToHub: (name: string) => `${name} genel bakış: modeller, fiyatlar ve karşılaştırmalar`,
    overviewLabel: (name: string) => `${name} hakkında genel bakış`,
    onThisPage: "Bu sayfada",
    timelineHeading: (name: string) => `${name} modellerinin çıkış tarihleri`,
    timelineIntro: (name: string) =>
      `Takip ettiğimiz ${name} modellerinin, şirketin kendi sayfalarında belirtilen çıkış tarihleri; en yenisi önce.`,
    priceHistoryHeading: "API fiyat değişiklikleri",
    priceHistoryCaption: (name: string) =>
      `${name} modellerinin kayıtlı API fiyat değişiklikleri, en yenisi önce; milyon token başına ABD doları, her biri bağlantısı verilen resmi sayfadan.`,
    priceHistoryModel: "Model",
    lastUpdated: (date: string) => `Son güncelleme: ${date}`,
    lastUpdatedNote: "Bu genel bakıştaki bilgiler, gösterilen tarihlerde aşağıdaki kaynaklarla karşılaştırılarak kontrol edildi.",
    overviewSources: "Bu genel bakışın kaynakları",
  },

  modelsIndex: {
    title: "Yapay zekâ modelleri",
    metaTitle: "Yapay zekâ modelleri ve API fiyatları",
    metaDescription: (d: { models: number; companies: number }) => [
      `${d.companies} şirketten ${d.models} yapay zekâ modeli; güncel olanlar önce, kullanımdan kalkanlar sonda.`,
      "Durum, bağlam penceresi ve milyon token başına API fiyatı, kaynaklarıyla.",
      "Durum, bağlam penceresi ve API fiyatı.",
    ],
    intro: (models: number, companies: number) =>
      `Takip ettiğimiz tüm yapay zekâ modelleri, şirketlere göre gruplanmış hâlde: ${companies} şirketten ${models} model. Fiyatlar milyon token başına ABD doları cinsindendir ve her biri, gösterilen tarihte şirketin resmi fiyat sayfasından alınmıştır.`,
    empty: "Henüz model yok.",
  },

  model: {
    metaTitle: (name: string, company: string, priced: boolean) =>
      priced
        ? [`${name} (${company}): API fiyatı ve özellikleri`, `${name}: API fiyatı ve özellikleri`, `${name} fiyatı`, name]
        : [`${name} (${company}): özellikler ve bağlam penceresi`, `${name}: özellikler ve bağlam penceresi`, `${name} özellikleri`, name],
    metaDescription: (d: {
      name: string;
      company: string;
      input: string | null;
      output: string | null;
      asOf: string | null;
      context: string | null;
      released: string | null;
      articles: number;
    }) => [
      d.input && d.output && d.asOf
        ? `${d.name} (${d.company}): milyon token başına API fiyatı girdi için ${d.input}, çıktı için ${d.output}; ${d.asOf} itibarıyla.`
        : `${d.name} (${d.company}): teknik özellikler, durum ve resmi kaynaklar.`,
      d.context ? `Bağlam penceresi: ${d.context} token.` : null,
      d.released ? `Çıkış tarihi: ${d.released}.` : null,
      d.articles > 0 ? `Kaynaklarıyla ${d.articles} analiz.` : null,
      `Diğer ${d.company} modellerine bağlantılarla.`,
    ],
    specsHeading: "Teknik özellikler",
    company: "Şirket",
    status: "Durum",
    releaseDate: "Çıkış tarihi",
    retirementDate: "Kullanımdan kalkış tarihi",
    contextWindow: "Bağlam penceresi",
    contextTokens: (n: string) => `${n} token`,
    modalities: "Modaliteler",
    modality: { text: "Metin", image: "Görsel", audio: "Ses", video: "Video" },
    pricingHeading: "API fiyatı",
    input: "Girdi",
    output: "Çıktı",
    perMTok: (price: string) => `1M token başına ${price}`,
    asOf: "Fiyat tarihi",
    source: "Kaynak",
    sourceLink: (company: string) => `${company} resmi fiyat sayfası`,
    noPricing:
      "Bu model için henüz resmi bir fiyat kaydedilmedi. Bir fiyatı ancak şirketin kendi fiyat sayfasında okuduktan sonra yayımlıyoruz.",
    historyHeading: "Fiyat geçmişi",
    historyCaption: (name: string) =>
      `${name} API fiyat değişiklikleri, eskiden yeniye, milyon token başına ABD doları cinsinden.`,
    historyDate: "Tarih",
    analysisHeading: "Bu modelden söz eden analizler",
    compareHeading: (name: string) => `${name} karşılaştırmaları`,
    siblingsHeading: (company: string) => `Diğer ${company} modelleri`,
    siblingsCaption: (company: string) =>
      `Diğer ${company} modelleri: durum, bağlam penceresi ve milyon token başına ABD doları cinsinden API fiyatı.`,
    companyLink: (company: string) => `Tüm ${company} modelleri, fiyatları ve analizleri`,
    allModels: "Takip ettiğimiz tüm yapay zekâ modelleri",
    pricingLink: "Takip edilen tüm modellerin API fiyatlarını karşılaştırın",
    seeAlso: "Ayrıca bakın",
    coverageNote:
      "Bu model hakkında henüz bir analiz yayımlamadık ve resmi verilerinin yalnızca bir kısmını kaydettik. Bu sayfa şimdilik elimizdeki bilgileri listeliyor ve modeli ele aldıkça genişleyecek.",
    contextColumn: "Bağlam (token)",
    notRecorded: "Kaydedilmedi",
    statusDated: {
      deprecated: (date: string) => `Kullanımdan kalkıyor, kapanış ${date}`,
      retired: (date: string) => `Kullanımdan kalktı ${date}`,
    },
    lifecycleNote: {
      deprecated: (company: string, date: string | null) =>
        date
          ? `${company} bu modeli kullanımdan kaldırma sürecine aldı ve ${date} tarihinde kapatmayı planlıyor.`
          : `${company} bu modeli kullanımdan kaldırma sürecine aldı.`,
      retired: (company: string, date: string | null) =>
        date
          ? `${company} bu modeli ${date} tarihinde kullanımdan kaldırdı. Artık sunulmuyor.`
          : `${company} bu modeli kullanımdan kaldırdı. Artık sunulmuyor.`,
    },
    currentModelsLead: (company: string) => `Güncel ${company} modelleri:`,
    replacedByLead: (company: string) => `${company}, yerine geçen model olarak şunu belirtiyor: `,
    replacedByTail: "",
    replacedBySource: "kaynak",
    replacesLabel: (company: string) => `Yerine geçtiği modeller (kaynak: ${company}):`,
    noPricingRetired: "Bu model artık satılmadığı için güncel bir fiyatı yok. Kayıtlı fiyat değişiklikleri aşağıda.",
    previousModel: "Önceki model",
    nextModel: "Sonraki model",
    siblingsEarlierHeading: (company: string) => `Eski ${company} modelleri`,
    generationLabel: "Komşu sürümler",
  },

  modelGroups: {
    current: "Güncel modeller",
    earlier: "Kullanımdan kalkan ve kalkmakta olanlar",
    earlierIntro: (name: string, count: number) =>
      `${count} eski ${name} modeli. Gösterilen fiyatlar, kaydedilen son fiyat ve yürürlüğe girdiği tarihtir.`,
    earlierCaption: (name: string) =>
      `Kullanımdan kalkan ve kalkmakta olan ${name} modelleri: durum, bağlam penceresi ve kaydedilen son API fiyatı (milyon token başına ABD doları).`,
    jumpLabel: "Bir şirkete git",
    jumpCount: (name: string, current: number, earlier: number) => `${name}: ${current} güncel, ${earlier} eski`,
  },

  pricingTable: {
    model: "Model",
    company: "Şirket",
    input: "Girdi / 1M token",
    output: "Çıktı / 1M token",
    contextWindow: "Bağlam penceresi",
    status: "Durum",
    asOf: "Fiyat tarihi",
  },

  pricing: {
    intro:
      "Resmi API fiyatı olan, takip ettiğimiz tüm modeller yan yana. Bir milyon girdi ve çıktı tokenının maliyetini ve her modelin ne kadar bağlam kabul ettiğini buradan karşılaştırabilirsiniz.",
    tableCaption: "Takip edilen modellerin API fiyatları; şirkete, ardından girdi fiyatına göre sıralı",
    asOfNote: (date: string) =>
      `Fiyatlar, her sağlayıcının resmi fiyat sayfasından alınmıştır ve milyon token başına ABD doları cinsindendir. Her satırda fiyatın son kontrol tarihi görünür; en güncel tarih ${date}. Fiyatlar değişebilir, bütçe yapmadan önce sağlayıcının sayfasından doğrulayın.`,
    unverifiedHeading: "Fiyatı henüz doğrulanmadı",
    unverifiedIntro: "Bu modeller için henüz doğrulanmış resmi bir fiyat kaydı yok.",
    unverifiedLabel: "Fiyatı henüz doğrulanmadı",
    tableCaptionCurrent: "Takip edilen modellerin güncel API fiyatları; şirkete, ardından duruma ve girdi fiyatına göre sıralı",
    historyHeading: "Kullanımdan kalkan modellerin fiyatları",
    historyIntro: (count: number) =>
      `${count} model artık satılmıyor ya da kullanımdan kalkıyor. Her satırda kaydettiğimiz son fiyat ve yürürlüğe girdiği tarih var; değişikliklerin tamamı modelin sayfasında.`,
    historyCaption: "Kullanımdan kalkan ve kalkmakta olan modellerin kaydedilen son API fiyatları (milyon token başına ABD doları)",
    historyDate: "Son fiyat tarihi",
    historyJump: "Kullanımdan kalkan modellerin fiyatlarına git",
    guideLead: "Token fiyatlandırmasına yeni misiniz?",
    companiesHeading: "Şirketlere göre fiyatlar",
    companiesIntro: "Her şirket sayfası, modellerini fiyatlarıyla ve onlar hakkındaki analizlerimizle birlikte listeler.",
  },

  compare: {
    indexIntro: "Şirketlerin ve modellerin yan yana karşılaştırması. Yalnızca kaynaklı bilgiler yer alır; kazanan ilan edilmez.",
    companiesBadge: "Şirketler",
    modelsBadge: "Modeller",
    missing: "\u2014",
    factsHeading: "Yan yana",
    figuresHeading: "Grafiklerle",
    modelsCaption: (name: string) => `${name} modelleri: bağlam penceresi ve API fiyatları`,
    specsCaption: (a: string, b: string) => `${a} ve ${b} teknik özellikleri`,
    property: "Özellik",
    company: "Şirket",
    status: "Durum",
    released: "Çıkış tarihi",
    contextWindow: "Bağlam penceresi",
    modalities: "Girdi türleri",
    inputPrice: "Girdi fiyatı / 1M token",
    outputPrice: "Çıktı fiyatı / 1M token",
    noModels: "Kayıtlı model yok.",
    latestFrom: (name: string) => `${name} hakkındaki son yazılar`,
    noPosts: "Henüz yazı yok.",
    relatedBoth: "İkisini de anan yazılar",
    relatedEither: "İkisinden birini anan yazılar",
    pagesHeading: "Daha fazlası",
    factsNote: "Rakamlar şirketlerin resmi sayfalarından alınmıştır. Bu sayfa olguları aktarır, ikisini sıralamaz.",
    modality: { text: "Metin", image: "Görsel", audio: "Ses", video: "Video" },
  },

  charts: {
    data: "Veriler",
    input: "Girdi",
    output: "Çıktı",
    model: "Model",
    company: "Şirket",
    date: "Tarih",
    today: "Bugün",
    released: "Çıkış",
    retirement: "Kapanış",
    noRetirement: "Duyurulmadı",
    duration: "Süre",
    months: (n: number) => `${n} ay`,
    lowest: "En düşük",
    highest: "En yüksek",
    models: "Model sayısı",
    yes: "Evet",
    no: "Hayır",
    source: "Kaynak:",
    sources: "Kaynaklar:",
    tokens: "Bağlam penceresi (token)",
    logNote: " Logaritmik ölçek: her kılavuz çizgisi bir öncekinin on katı.",
    recorded: (date: string) => `Fiyatlar, sağlayıcıların yayımladığı fiyat sayfalarından model kayıtlarımıza ${date} itibarıyla işlenen değerlerdir.`,
    priceBars: {
      title: "Milyon token başına API fiyatı",
      caption: (measure: "both" | "input" | "output") =>
        measure === "both"
          ? "Milyon token başına standart API fiyatı (ABD doları): gri çubuk girdi, siyah çubuk çıktı."
          : `Milyon token başına standart ${measure === "input" ? "girdi" : "çıktı"} fiyatı (ABD doları).`,
    },
    priceHistory: {
      title: (names: string) => `${names} fiyat geçmişi`,
      caption: (measure: "input" | "output") =>
        `Kaydedilen her değişiklikte milyon token başına ${measure === "input" ? "girdi" : "çıktı"} fiyatı (ABD doları); çizgi her fiyatı bir sonraki değişikliğe kadar korur.`,
      shared: "Tüm paneller aynı fiyat ölçeğini kullanır; her panel kendi modelinin tarihlerini kapsar.",
    },
    priceRanges: {
      title: "Şirketlerin güncel modellerinde fiyat aralığı",
      caption: (measure: "input" | "output") =>
        `Fiyatı yayımlanmış her güncel modelin milyon token başına ${measure === "input" ? "girdi" : "çıktı"} fiyatı (her nokta bir model), en ucuzdan en pahalıya.`,
      bothCaption: "Fiyatı yayımlanmış her güncel modelin milyon token başına girdi (gri) ve çıktı (siyah) fiyatı; her nokta bir model.",
      rowLabel: (company: string, measure: "input" | "output") => `${company}, ${measure === "input" ? "girdi" : "çıktı"}`,
    },
    contextScale: {
      title: "Bağlam penceresi büyüklüğü",
      caption: "Token cinsinden en büyük bağlam penceresi; çubuk boyları ölçeklidir.",
    },
    timeline: {
      title: (names: string) => `Çıkış zaman çizelgesi: ${names}`,
      caption: (names: string) => `Takip ettiğimiz ${names} modellerinin API çıkış tarihleri, sağlayıcıların duyuru ve değişiklik kayıtlarına göre.`,
    },
    lifespan: {
      title: (name: string) => `${name} modelleri ne kadar satışta kaldı`,
      caption: "Her çubuk çıkıştan kapanışa uzanır; gri bölüm duyurulmuş bir kapanışa kalan süreyi, dikey çizgi bugünü gösterir.",
    },
    modality: {
      title: "Girdi türleri",
      caption: "Sağlayıcısına göre her modelin kabul ettiği girdi türleri.",
    },
    position: {
      title: (model: string, company: string) => `${model}, ${company} güncel modelleri arasında`,
      caption: (model: string) => `Şirketin fiyatı yayımlanmış güncel modellerinin milyon token başına girdi fiyatı (ABD doları); siyah çubuk ${model}.`,
    },
    lineup: {
      title: (company: string) => `${company} güncel modelleri, fiyata göre`,
      caption: "Güncel modellerin milyon token başına girdi (gri) ve çıktı (siyah) fiyatı, ABD doları, girdi fiyatına göre sıralı.",
    },
    pricingOverview: {
      title: "Şirketlere göre güncel girdi fiyatları",
      caption: "Fiyatı yayımlanmış her güncel modelin milyon token başına girdi fiyatı (ABD doları), her şirket içinde sıralı ve tüm panellerde aynı ölçekle. Kesin rakamlar aşağıdaki tabloda.",
      dataLink: "Veriler: aşağıdaki fiyat tablosu",
    },
    desc: {
      ranked: (count: number, high: string, low: string) => `${count} değer. En yüksek: ${high}. En düşük: ${low}.`,
      history: (name: string, first: string, last: string, changes: number) => `${name}: ${first} ile başladı, son fiyat ${last}; ${changes} değişiklik.`,
      range: (name: string, count: number, low: string, high: string) => `${name}: ${count} model, ${low} ile ${high} arası.`,
      timeline: (count: number, first: string, last: string) => `${first} ile ${last} arasında ${count} çıkış.`,
      lifespan: (count: number, longest: string) => `${count} model. En uzun süre satışta kalan: ${longest}.`,
      modality: (count: number) => `${count} modelin girdi türleri.`,
    },
  },

  topic: {
    otherTopics: "Diğer konular",
    pagedHeading: (name: string, n: number) => `${name}, sayfa ${n}`,
  },

  pages: {
    home: {
      title: "OpenAI ve yapay zekâ: bağımsız analizler | Model Ledger",
      description:
        "OpenAI, Anthropic, Google ve diğer yapay zekâ şirketlerinin modelleri ve API fiyatları üzerine bağımsız analiz ve veriler. OpenAI ile bir bağlantımız yoktur.",
      empty: "Henüz yazı yok.",
    },
    models: {
      description: "Takip ettiğimiz tüm yapay zekâ modelleri: şirketi, durumu, bağlam penceresi ve güncel API fiyatı.",
    },
    compareIndex: {
      title: "Yapay zekâ karşılaştırmaları",
      description: (d: { companies: number; models: number }) => {
        const count = d.companies + d.models;
        if (count === 0)
          return "Yapay zekâ şirketleri ve modellerinin yan yana karşılaştırması: kaynaklı fiyatlar, bağlam pencereleri ve çıkış tarihleri. Henüz yayımlanmış karşılaştırma yok.";
        return firstInRange(
          [
            `Yapay zekâ şirketlerinin ve modellerinin ${count} yan yana karşılaştırması (${d.companies} şirket çifti, ${d.models} model çifti): kaynaklı fiyatlar, bağlam pencereleri ve çıkış tarihleri. Kazanan ilan edilmez.`,
            `${count} yan yana karşılaştırma (${d.companies} şirket çifti, ${d.models} model çifti): kaynaklı fiyatlar, bağlam pencereleri ve çıkış tarihleri. Kazanan ilan edilmez.`,
          ],
          META_DESCRIPTION_MIN,
          META_DESCRIPTION_MAX,
        );
      },
      empty: "Henüz yayımlanmış bir karşılaştırma yok.",
    },
    compare: {
      title: (a: string, b: string, kind: "companies" | "models") =>
        firstWithin(
          kind === "companies"
            ? [`${a} ile ${b}: modeller ve API fiyatları`, `${a} ile ${b} karşılaştırması`, `${a} ile ${b}`]
            : [
                `${a} ile ${b}: fiyat, bağlam penceresi ve özellikler`,
                `${a} ile ${b}: fiyat ve özellik karşılaştırması`,
                `${a} ile ${b}: fiyat ve özellikler`,
                `${a} ile ${b}`,
              ],
          META_TITLE_MAX,
        ),
      description: (d: { a: string; b: string; kind: "companies" | "models"; aModels: number; bModels: number }) =>
        firstInRange(
          d.kind === "companies"
            ? [
                `${d.a} ve ${d.b} yan yana: kayıtlı ${d.aModels} ve ${d.bModels} modelin API fiyatları ve bağlam pencereleri, ayrıca ilgili son yazılar. Her veri kaynaklıdır.`,
                `${d.a} ve ${d.b}: kayıtlı ${d.aModels} ve ${d.bModels} modelin API fiyatları ve bağlam pencereleri, ayrıca ilgili son yazılar. Her veri kaynaklıdır.`,
                `${d.a} ve ${d.b}: kayıtlı ${d.aModels} ve ${d.bModels} modelin API fiyatları ve bağlam pencereleri, ayrıca ilgili son yazılar.`,
              ]
            : [
                `${d.a} ve ${d.b} yan yana: milyon token başına API fiyatı, bağlam penceresi, girdi türleri ve çıkış tarihi; her rakam resmi kaynağına bağlanır.`,
                `${d.a} ve ${d.b} yan yana: API fiyatı, bağlam penceresi, girdi türleri ve çıkış tarihi; her rakam resmi kaynağına bağlanır.`,
                `${d.a} ve ${d.b}: API fiyatı, bağlam penceresi, girdi türleri ve çıkış tarihi; rakamlar resmi kaynaklardan.`,
              ],
          META_DESCRIPTION_MIN,
          META_DESCRIPTION_MAX,
        ),
    },
    pricing: {
      title: "Yapay zekâ API fiyatları",
      description: (d: { models: number; companies: number }) =>
        `${d.companies} şirketten ${d.models} yapay zekâ modelinin milyon token başına ABD doları cinsinden API fiyatları ve bağlam pencereleri; her fiyatın kaynağı ve tarihiyle.`,
    },
    topic: {
      description: (name: string, count: number) =>
        `Model Ledger'dan ${name} hakkında ${count} yazı: her bilgisi kaynağına ve kaynağın erişim tarihine bağlanan bağımsız analizler.`,
      empty: "Bu konuda henüz yazı yok.",
    },
    notFound: {
      title: "Sayfa bulunamadı",
      description: "Bu sayfa yok ya da taşınmış.",
      body: "Aradığınız sayfa yok ya da başka bir adrese taşınmış.",
      backHome: "Ana sayfaya dön",
    },
  },
};

export const dictionaries: Record<Lang, Dictionary> = { en, tr };

export function getDictionary(lang: Lang): Dictionary {
  return dictionaries[lang];
}
