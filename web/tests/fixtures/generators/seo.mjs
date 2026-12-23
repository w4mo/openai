// Content for the SEO suite's fixture builds (tests/seo/build-fixtures.mjs).
// Deterministic: same call, same files. Each writer takes the root of an
// already-copied base tree and adds files to it.
//
//   writeHostilePosts(root)       seo-hostile: titles/descriptions with markup,
//                                 quotes, ampersands, emoji, RTL marks, long
//                                 words, padding; seoTitle at 59/60; plain
//                                 titles at the 45/46 suffix boundary
//   writePaginationPosts(root)    seo-pagination: list sizes 20, 21, 40, 41
//   writeAutolinkContent(root)    seo-autolink: entity-name boundary cases
//   writeLinkFailures(root)       seo-link-failures: one post per broken-link class
import fs from "node:fs";
import path from "node:path";

const SOURCES = (date) => `sources:
  - title: "OpenAI pricing"
    url: "https://openai.com/api/pricing"
    retrievedAt: ${date}
  - title: "OpenAI models"
    url: "https://openai.com/api/models"
    retrievedAt: ${date}`;

/** YAML double-quoted scalar (JSON strings are valid YAML double-quoted scalars). */
const q = (s) => JSON.stringify(s);

function post({ lang, slug, key, title, seoTitle, description, type = "analysis", date = "2026-12-10", updated, companies = ["openai"], models = [], topics = ["guides"], body }) {
  return {
    rel: `posts/${lang}/${slug}.mdx`,
    text: `---
title: ${q(title)}
${seoTitle !== undefined ? `seoTitle: ${q(seoTitle)}\n` : ""}description: ${q(description)}
lang: ${lang}
translationKey: ${key}
type: ${type}
publishedAt: ${date}
updatedAt: ${updated ?? date}
companies:
${companies.map((c) => `  - ${c}`).join("\n")}
${models.length ? `models:\n${models.map((m) => `  - ${m}`).join("\n")}\n` : ""}topics:
${topics.map((t) => `  - ${t}`).join("\n")}
summary:
  - ${q(lang === "en" ? `Summary line one of ${key}.` : `${key} özet satırı bir.`)}
  - ${q(lang === "en" ? `Summary line two of ${key}.` : `${key} özet satırı iki.`)}
${SOURCES(date)}
---

${body ?? (lang === "en" ? `Body of the ${key} fixture post.\n\n## Section\n\nMore text.\n` : `${key} test yazısının gövdesi.\n\n## Bölüm\n\nDaha fazla metin.\n`)}`,
  };
}

function write(root, files) {
  for (const f of files) {
    const abs = path.join(root, f.rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof f.text === "string" ? f.text : JSON.stringify(f.text, null, 2) + "\n");
  }
}

const len = (s) => [...s].length;
function assertLen(s, n, what) {
  if (len(s) !== n) throw new Error(`seo fixture: ${what} must be ${n} code points, is ${len(s)}: ${s}`);
  return s;
}

/* ------------------------------------------------------------ hostile --- */

/** Titles with exact lengths (code points); the specs read these back. */
export const HOSTILE = {
  seo59: assertLen("Işık, İçerik ve Şirket: Çağdaş Öğün fiyatları ve üç kâr not", 59, "seo59"),
  seo60: assertLen("İçerik, Işık ve Şirket: Çağdaş Öğün fiyatları ve üç kâr notu", 60, "seo60"),
  title60: assertLen("Şirket, Işık ve İçerik: Çağdaş Öğün fiyatları ve üç kâr notu", 60, "title60"),
  title45: assertLen("Orbit 2 and Acme One input pricing, side by s", 45, "title45"),
  title46: assertLen("Orbit 2 and Acme One output pricing, side by s", 46, "title46"),
  markup: 'Tags like </script><b>bold</b> & "quotes" in a title',
  emoji: "Emoji 🚀 and RTL marks ‏ in one title: שלום and مرحبا",
  longWord: "Pneumonoultramicroscopicsilicovolcanoconiosisandthensome is one word",
  padded: "   Padded title with spaces around it   ",
  trQuotes: "“Akıllı” tırnaklar & <etiket> ve ‘tek’ tırnak: İstanbul’un fiyatları",
};

export function writeHostilePosts(root) {
  const long = "Orbit 2 versus Acme One, a very long headline that needs a separate and shorter search title";
  write(root, [
    post({
      lang: "en", slug: "markup-in-title", key: "markup-in-title", title: HOSTILE.markup,
      description: `Hostile metadata: a title with </script>, <b>tags</b>, ampersands & "double" or 'single' quotes must stay text everywhere it is printed.`,
    }),
    post({
      lang: "en", slug: "emoji-and-rtl", key: "emoji-and-rtl", title: HOSTILE.emoji,
      description: "Hostile metadata: emoji 🚀 and a right-to-left mark ‏ with Hebrew שלום and Arabic مرحبا text in the description of one post.",
    }),
    post({
      lang: "en", slug: "long-word-title", key: "long-word-title", title: HOSTILE.longWord,
      description: "Hostile metadata: Pneumonoultramicroscopicsilicovolcanoconiosisandthensome is a single very long word that has to wrap everywhere.",
    }),
    post({
      lang: "en", slug: "padded-title", key: "padded-title", title: HOSTILE.padded,
      description: "   Hostile metadata: the title and this description are written with leading and trailing spaces in the frontmatter file.   ",
    }),
    post({
      lang: "en", slug: "title-45", key: "title-45", title: HOSTILE.title45,
      description: "Boundary fixture: a 45-character title is the longest that still gets the site name suffix within the 60-character title budget.",
    }),
    post({
      lang: "en", slug: "title-46", key: "title-46", title: HOSTILE.title46,
      description: "Boundary fixture: a 46-character title is one too long for the site name suffix, so the document title is the bare title text.",
    }),
    post({
      lang: "tr", slug: "seo-baslik-59", key: "seo-baslik-59", title: `${long} (59)`, seoTitle: HOSTILE.seo59,
      description: "Sınır testi: 59 karakterlik Türkçe seoTitle, ı İ ş ğ ç ö ü â harfleriyle; belge başlığı tam olarak bu metin olmalı, kesilmemeli.",
    }),
    post({
      lang: "tr", slug: "seo-baslik-60", key: "seo-baslik-60", title: `${long} (60)`, seoTitle: HOSTILE.seo60,
      description: "Sınır testi: tam 60 karakterlik Türkçe seoTitle; şema bunu kabul etmeli ve belge başlığı site adı eklenmeden aynen kalmalı.",
    }),
    post({
      lang: "tr", slug: "baslik-60-seo-yok", key: "baslik-60-seo-yok", title: HOSTILE.title60,
      description: "Sınır testi: seoTitle olmadan tam 60 karakterlik Türkçe başlık; belge başlığı bu başlığın kendisi olmalı ve site adı eklenmemeli.",
    }),
    post({
      lang: "tr", slug: "akilli-tirnaklar", key: "akilli-tirnaklar", title: HOSTILE.trQuotes,
      description: "Düşmanca üst veri: “akıllı” tırnaklar, & işareti, <etiket> gibi açılı ayraçlar ve İstanbul’un kesme işareti metin olarak kalmalı.",
    }),
  ]);
}

/* --------------------------------------------------------- pagination --- */

/**
 * en: 41 posts. openai lists posts 1-40 (40 = exactly two full pages of 20),
 * acme lists posts 21-41 (21 = one item on page 2), topic `guides` has posts
 * 1-20 (exactly one page), `pricing-notes` posts 21-41 (21), home 41 (page 3
 * holds one item). tr: 20 posts (translations of en 1-20): home, openai and
 * `guides` hold exactly 20 (one page, no /page/2/).
 */
export const PAGINATION = { en: 41, tr: 20, pageSize: 20 };

export function writePaginationPosts(root) {
  const files = [];
  const day = (i) => new Date(Date.UTC(2026, 11, 20) - i * 86_400_000).toISOString().slice(0, 10);
  for (let i = 1; i <= PAGINATION.en; i++) {
    const n = String(i).padStart(2, "0");
    const companies = [...(i <= 40 ? ["openai"] : []), ...(i >= 21 ? ["acme"] : [])];
    const topics = [i <= 20 ? "guides" : "pricing-notes"];
    files.push(
      post({
        lang: "en", slug: `paged-post-${n}`, key: `paged-${n}`, date: day(i), companies, topics,
        title: `Pagination boundary post ${n} of ${PAGINATION.en}`,
        description: `Pagination fixture post ${n}: list sizes of exactly 20, 21, 40 and 41 posts must split into the right pages, each with its own canonical URL.`,
      }),
    );
    if (i <= PAGINATION.tr) {
      files.push(
        post({
          lang: "tr", slug: `sayfali-yazi-${n}`, key: `paged-${n}`, date: day(i), companies: ["openai"], topics,
          title: `Sayfalama sınır yazısı ${n} / ${PAGINATION.tr}`,
          description: `Sayfalama test yazısı ${n}: tam 20 yazılık listeler tek sayfada kalmalı ve hiçbir zaman boş bir ikinci sayfa üretmemeli, ki bu önemli.`,
        }),
      );
    }
  }
  write(root, files);
}

/* ----------------------------------------------------------- autolink --- */

const model = (id, name, companyId, extra = {}) => ({
  rel: `entities/models/${id}.json`,
  text: {
    id, slug: id, name, companyId, status: "current", modalities: ["text"],
    summary: { en: `Fixture model ${name}.`, tr: `${name} test modeli.` },
    ...extra,
  },
});
const priced = (input, output) => ({
  releaseDate: "2026-09-01",
  contextWindowTokens: 128000,
  pricing: { inputPerMTok: input, outputPerMTok: output, currency: "USD", asOf: "2026-12-01", sourceUrl: "https://openai.com/api/pricing" },
});
const company = (id, name, website) => ({
  rel: `entities/companies/${id}.json`,
  text: {
    id, slug: id, name,
    tagline: { en: `Fixture company ${name}.`, tr: `${name} test şirketi.` },
    description: { en: `Fixture data for the auto-link boundary cases: ${name}.`, tr: `Otomatik bağlantı sınır durumları için test verisi: ${name}.` },
    website,
  },
});

/** Expected automatic links of the auto-link posts, in document order (text, entity id). */
export const AUTOLINK_EXPECTED = {
  en: [
    ["Nova Pro", "model:nova-pro"],
    ["Orbit 2.5", "model:orbit-2-5"],
    ["Orbit 2", "model:orbit-2"],
    ["Orbit-X", "model:orbit-x"],
    ["Nova", "model:nova"],
    ["Dot.Co", "company:dot-co"],
    ["OpenAI", "company:openai"],
    ["Acme AI", "company:acme"],
  ],
  tr: [
    ["OpenAI", "company:openai"],
    ["Orbit 2.5", "model:orbit-2-5"],
    ["Nova Pro", "model:nova-pro"],
    ["Dot.Co", "company:dot-co"],
    ["Acme AI", "company:acme"],
  ],
};

export function writeAutolinkContent(root) {
  write(root, [
    company("dot-co", "Dot.Co", "https://dotco.dev"),
    company("tablehead", "Tablehead Co", "https://tablehead.dev"),
    model("orbit-2-5", "Orbit 2.5", "openai", priced(1, 4)),
    model("orbit-x", "Orbit-X", "openai", priced(5, 20)),
    model("nova", "Nova", "dot-co", priced(0.5, 2)),
    model("nova-pro", "Nova Pro", "dot-co", priced(3, 12)),
    model("lumen", "Lumen", "dot-co", priced(2, 2)),
    // Thin: no facts and no post lists it, so its page is noindex and never linked.
    model("ghost", "Ghost", "dot-co"),
    post({
      lang: "en", slug: "autolink-boundaries", key: "autolink-boundaries", type: "explainer",
      title: "Auto-link boundaries: substrings, dots, dashes and quotes",
      description: "Fixture post for the entity linker at the export level: names inside other words, names with dots and dashes, quotes, emphasis and tables.",
      companies: ["openai", "dot-co", "acme"], models: ["orbit-2", "orbit-2-5", "orbit-x", "nova", "nova-pro"],
      body: `Supernova and Novateur are ordinary words; the first real mention is "Nova Pro" in quotes.

Orbit 2.5 is newer than Orbit 2, and (Orbit-X) sits in parentheses.

*Nova* in emphasis is a standalone mention. Dot.Co publishes the list. OpenAI’s rates are quoted with a typographic apostrophe.

## Lumen and Ghost in a heading

Ghost has a thin page and is never linked.

| Vendor | Note |
| --- | --- |
| Acme AI | only mentioned in this table cell |
| Value | see the header of the next table |

| Tablehead Co | Other |
| --- | --- |
| a | b |
`,
    }),
    post({
      lang: "tr", slug: "otomatik-baglanti-sinirlari", key: "autolink-boundaries", type: "explainer",
      title: "Otomatik bağlantı sınırları: alt dizgiler, noktalar ve tırnaklar",
      description: "Varlık bağlayıcısı için test yazısı: başka kelimelerin içindeki adlar, nokta ve tire içeren adlar, tırnaklar ve kesme işaretli Türkçe ekler.",
      companies: ["openai", "dot-co", "acme"], models: ["orbit-2", "orbit-2-5", "orbit-x", "nova", "nova-pro"],
      body: `OpenAI'ın fiyatları düz kesme işaretiyle, Orbit 2.5’in fiyatları kıvrık kesme işaretiyle yazılır. Nova Pro’nun adı da öyle.

Supernova bir kelimedir. Dot.Co’nun listesi var.

## Lumen başlıkta

| Satıcı | Not |
| --- | --- |
| Acme AI | yalnızca bu tablo hücresinde |
`,
    }),
  ]);
}

/* ------------------------------------------------------ link failures --- */

/**
 * Overlay for fail-base: one post per broken internal link class, plus an
 * alias clash. Each must be reported as an ERROR naming its file and line,
 * and the build must fail. `line` is the file line of the link.
 */
export const LINK_FAILURES = [
  { file: "posts/en/link-protocol-relative.mdx", href: "//openai.com.tr/pricing/", message: "protocol-relative URL" },
  { file: "posts/en/link-absolute-internal.mdx", href: "https://openai.com.tr/pricing/", message: "internal link written as an absolute URL" },
  { file: "posts/en/link-relative.mdx", href: "pricing/", message: "relative internal link" },
  { file: "posts/en/link-query-string.mdx", href: "/pricing/?ref=1", message: "has a query string" },
  { file: "posts/en/link-no-trailing-slash.mdx", href: "/pricing", message: "must end with a slash" },
  { file: "posts/en/link-own-translation.mdx", href: "/tr/blog/kendi-cevirisine-baglanti/", message: "points to the Turkish site" },
  { file: "posts/en/link-noindex-model.mdx", href: "/models/thin-one/", message: "points to a noindex page" },
  { file: "posts/en/link-broken-model.mdx", href: "/models/no-such-model/", message: "broken internal link" },
];
export const ALIAS_CLASH = { file: "entities/models/orbit-clash.json", message: "alias `Orbit` is also used by" };

export function writeLinkFailures(root) {
  const files = LINK_FAILURES.map((f) => {
    const slug = path.basename(f.file, ".mdx");
    return post({
      lang: "en", slug, key: slug,
      title: `Broken link class: ${slug}`,
      description: `Failing-build fixture: the body links ${f.href}, which the content validation must reject with a clear message and a file line.`,
      models: ["orbit-2"], topics: ["pricing-notes"],
      body: `A valid paragraph.\n\nThis sentence links [here](${f.href}).\n`,
    });
  });
  // The own-translation case needs the Turkish post to exist (so only the language is wrong).
  files.push(
    post({
      lang: "tr", slug: "kendi-cevirisine-baglanti", key: "link-own-translation", topics: ["pricing-notes"],
      title: "Kendi çevirisine bağlanan yazı",
      description: "Hatalı derleme testi: İngilizce sürüm bu Türkçe yazıya bağlanıyor; içerik doğrulaması bunu dil hatası olarak reddetmeli.",
      body: "Geçerli bir paragraf.\n",
    }),
  );
  files.push(model("thin-one", "Thin One", "openai"));
  files.push({ rel: "entities/models/orbit-alias-a.json", text: { ...model("orbit-alias-a", "Orbit Alias A", "openai", priced(1, 1)).text, aliases: ["Orbit"] } });
  files.push({ rel: ALIAS_CLASH.file, text: { ...model("orbit-clash", "Orbit Clash", "openai", priced(1, 1)).text, aliases: ["Orbit"] } });
  write(root, files);
}

/** 1-based file line of the first occurrence of `needle` in a written fixture file. */
export function lineOf(root, rel, needle) {
  const lines = fs.readFileSync(path.join(root, rel), "utf8").split("\n");
  return lines.findIndex((l) => l.includes(needle)) + 1;
}
