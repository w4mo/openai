// Writes N paired English/Turkish posts into `<contentRoot>/posts/{en,tr}/`
// for the volume fixture. Deterministic: same N, same files.
import fs from "node:fs";
import path from "node:path";

export const VOLUME_POSTS = 60;

const TYPES = ["analysis", "guide", "explainer", "comparison", "benchmark", "timeline"];
const MODELS = [["orbit-2"], ["orbit-2-mini"], ["acme-one"], ["orbit-2", "acme-one"]];

function isoDay(offset) {
  const d = new Date(Date.UTC(2026, 11, 20) - offset * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function post(lang, i) {
  const n = String(i + 1).padStart(2, "0");
  const date = isoDay(i);
  const models = MODELS[i % MODELS.length];
  const companies = [...new Set(models.map((m) => (m.startsWith("acme") ? "acme" : "openai")))];
  const en = lang === "en";
  const title = en ? `Volume fixture post number ${n} about model prices` : `Hacim test yazısı ${n}: model fiyatları üzerine`;
  const description = en
    ? `Generated fixture post ${n} of ${VOLUME_POSTS}, used to see how feeds, company pages and topic pages behave with many posts.`
    : `${VOLUME_POSTS} test yazısından ${n}. yazı; akışların, şirket ve konu sayfalarının çok sayıda yazıyla nasıl davrandığını görmek için.`;
  const body = en
    ? `This is generated fixture post ${n}.\n\n## Section\n\nSome text about prices for ${models.join(" and ")}.\n`
    : `Bu, otomatik üretilmiş ${n}. test yazısıdır.\n\n## Bölüm\n\n${models.join(" ve ")} fiyatları hakkında biraz metin.\n`;
  return `---
title: "${title}"
description: "${description}"
lang: ${lang}
translationKey: volume-post-${n}
type: ${TYPES[i % TYPES.length]}
publishedAt: ${date}
updatedAt: ${date}
companies:
${companies.map((c) => `  - ${c}`).join("\n")}
models:
${models.map((m) => `  - ${m}`).join("\n")}
topics:
  - ${i % 3 === 0 ? "guides" : "pricing-notes"}
summary:
  - "${en ? "Generated summary line one." : "Üretilmiş özet satırı bir."}"
  - "${en ? "Generated summary line two." : "Üretilmiş özet satırı iki."}"
sources:
  - title: "OpenAI pricing"
    url: "https://openai.com/api/pricing"
    retrievedAt: ${date}
  - title: "Acme AI pricing"
    url: "https://www.acme-ai.dev/pricing"
    retrievedAt: ${date}
---

${body}`;
}

export function generateVolumePosts(contentRoot, count = VOLUME_POSTS) {
  for (const lang of ["en", "tr"]) {
    const dir = path.join(contentRoot, "posts", lang);
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < count; i++) {
      const slug = lang === "en" ? `volume-post-${String(i + 1).padStart(2, "0")}` : `hacim-yazisi-${String(i + 1).padStart(2, "0")}`;
      fs.writeFileSync(path.join(dir, `${slug}.mdx`), post(lang, i));
    }
  }
}
