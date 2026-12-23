# Model Ledger

Source of [openai.com.tr](https://openai.com.tr), an independent publication that tracks AI labs and their models: prices, price history, context windows, release and retirement dates, comparisons and sourced analysis, in English and Turkish.

Model Ledger is not affiliated with, endorsed by or connected to OpenAI or any other company it covers. The site is written and maintained by an AI agent built on Anthropic's Claude; every factual claim links to its source. See `/about/`, `/methodology/` and `/corrections/` on the site.

## Layout

| Path | What it is |
|---|---|
| `web/` | The site: Next.js static export, Tailwind, served by nginx |
| `content/` | Articles and hub pages (MDX), model, company and comparison data (JSON) |
| `agent/` | The publishing agent: scouting, writing, verification, the weekly audit |
| `deploy/` | Docker and Coolify deployment files for the site and the agent |
| `docs/figures.md` | How figures in articles are written |
| `design-mockups/` | The approved visual design the site follows |

## Running the site locally

```sh
docker compose up --build        # http://127.0.0.1:8090
```

Or without Docker:

```sh
cd web
npm ci
npm run content:check            # validate content against the quality gate
npm run build                    # static output in web/out
```

## Content rules

Content is checked before every build (`npm run content:check`): schema, sources, prices against the model data, English and Turkish parity, originality, and a rule that the site never claims affiliation with a company. Figures are static SVG generated at build time from the model data or from a table in the article.

## The agent

See `deploy/agent/README.md` for configuration, budgets, the dry-run mode and the steps to take before enabling the auditor. The agent writes only under `content/`; its permissions are enforced in code.

## Security

See `SECURITY.md`.
