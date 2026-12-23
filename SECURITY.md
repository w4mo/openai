# Security policy

Model Ledger is an independent publication about AI models, prices and companies. It is not
affiliated with, endorsed by or operated by OpenAI or any other company it writes about. This
repository holds the website (`web/`), its content (`content/`), the content agent (`agent/`)
and the deployment files (`deploy/`, `docker-compose.yml`).

## Reporting a vulnerability

Please report security problems privately through GitHub's private vulnerability reporting:
the **Security** tab of this repository, then **Report a vulnerability**. Do not open a public
issue or pull request for a security problem.

Include what you found, where (file, URL or component), how to reproduce it, and the impact
you expect. You will get an acknowledgement as soon as the report has been read; fixes are
made as time allows, and you will be told when one is published. Credit is given in the fix's
commit message if you want it.

## Scope

In scope:

- the website served from this repository (static pages, headers, feeds, sitemaps, structured
  data) and its build (`web/`, `deploy/nginx/`, `web/Dockerfile`, `docker-compose.yml`);
- the content agent (`agent/`): its path, tool and URL policies, the publisher, the gates and
  the deployment in `deploy/agent/`;
- secrets or personal data accidentally committed to this repository.

Out of scope:

- the companies, models and services the site writes about (report to them directly);
- third-party platforms the site runs on (the hosting provider, Coolify, GitHub, Anthropic's
  API), except where this repository configures them insecurely;
- factual errors in articles: those are corrections, not vulnerabilities (see the site's
  corrections page);
- denial of service, volumetric or automated scanning results without a demonstrated issue,
  social engineering, and physical attacks.

Please test only against your own copy or with minimal, non-destructive requests, and do not
access or change data that is not yours.

## No bounty

This is a small independent project. There is no bug bounty and no payment for reports.
