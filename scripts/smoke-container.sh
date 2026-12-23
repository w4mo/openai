#!/usr/bin/env bash
# Smoke test for the RUNNING web container (nginx serving the static export).
#
#   scripts/smoke-container.sh [BASE_URL] [CANONICAL_HOST]
#   scripts/smoke-container.sh http://127.0.0.1:8090 openai.com.tr
#
# Defaults: BASE_URL=http://127.0.0.1:8090, CANONICAL_HOST=openai.com.tr.
# Host-header checks (noindex, HSTS, www redirect) send a spoofed Host, so they
# only make sense when BASE_URL reaches the container directly (local port).
# Against a public URL set SKIP_HOST_CHECKS=1; the canonical host is then
# checked through BASE_URL itself.
# Requires: bash, curl, grep. Exit code = number of failed checks (0 = pass).
set -uo pipefail

BASE="${1:-http://127.0.0.1:8090}"
BASE="${BASE%/}"
CANON="${2:-openai.com.tr}"
SKIP_HOST_CHECKS="${SKIP_HOST_CHECKS:-0}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); printf '  ok    %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  FAIL  %s\n' "$1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

# fetch NAME PATH [curl args...] -> $TMP/NAME.h (headers), $TMP/NAME.b (body)
fetch() {
  local name="$1" path="$2"
  shift 2
  curl -sS --max-time 15 -D "$TMP/$name.h" -o "$TMP/$name.b" "$@" "$BASE$path" || true
  tr -d '\r' <"$TMP/$name.h" >"$TMP/$name.hh"
}
status() { head -n1 "$TMP/$1.hh" | awk '{print $2}'; }
header() { grep -i "^$2:" "$TMP/$1.hh" | head -n1 | cut -d: -f2- | sed 's/^ *//'; }
has_header() { grep -qi "^$2:" "$TMP/$1.hh"; }

echo "smoke-container: $BASE (canonical host: $CANON)"

echo "health"
fetch health /healthz
check "/healthz -> 200" '[ "$(status health)" = 200 ]'

echo "pages"
fetch home /
check "/ -> 200" '[ "$(status home)" = 200 ]'
check "/ has <html lang=\"en\">" 'grep -q "<html[^>]* lang=\"en\"" "$TMP/home.b"'
check "/ is text/html; charset=utf-8" '[[ "$(header home content-type)" == "text/html; charset=utf-8" ]]'
fetch tr /tr/
check "/tr/ -> 200" '[ "$(status tr)" = 200 ]'
check "/tr/ has <html lang=\"tr\">" 'grep -q "<html[^>]* lang=\"tr\"" "$TMP/tr.b"'
deep="$(grep -o 'href="/blog/[^"/]\{1,\}/"' "$TMP/home.b" | head -n1 | cut -d'"' -f2)"
deep="${deep:-/methodology/}"
fetch deep "$deep"
check "deep page $deep -> 200" '[ "$(status deep)" = 200 ]'

echo "redirects"
noslash="${deep%/}"
fetch redir "$noslash" -H "X-Forwarded-Proto: https"
loc="$(header redir location)"
check "$noslash -> 301" '[ "$(status redir)" = 301 ]'
# Relative (/x/) or same-scheme absolute; never http:// or an internal port.
check "Location is the slash URL ($loc)" '[[ "$loc" == "$deep" || "$loc" == "${BASE%%://*}://"*"$deep" ]]'
check "Location has no http:// or :8080" '[[ "$loc" != http://* && "$loc" != *:8080* ]]'
fetch redirq "$noslash?ref=x"
check "query string kept on 301 ($(header redirq location))" '[[ "$(header redirq location)" == *"$deep?ref=x" ]]'
fetch idx "${deep}index.html"
check "${deep}index.html -> 301 ${deep}" '[ "$(status idx)" = 301 ] && [[ "$(header idx location)" == *"$deep" ]]'

echo "404"
fetch nf /this-page-does-not-exist-smoke/
check "unknown URL -> 404 (not a soft 404)" '[ "$(status nf)" = 404 ]'
check "404 body is the site 404 page" 'grep -q "<html" "$TMP/nf.b" && grep -qi "not found" "$TMP/nf.b"'
fetch nftr /tr/bu-sayfa-yok-smoke/
check "unknown /tr/ URL -> 404" '[ "$(status nftr)" = 404 ] && grep -q "<html" "$TMP/nftr.b"'
check "unknown /tr/ URL gets the Turkish 404 (lang=tr, noindex)" 'grep -q "<html[^>]* lang=\"tr\"" "$TMP/nftr.b" && grep -qi "bulunamad" "$TMP/nftr.b" && grep -q "noindex" "$TMP/nftr.b"'
check "unknown URL gets the English 404 (lang=en)" 'grep -q "<html[^>]* lang=\"en\"" "$TMP/nf.b"'
fetch nftrdoc /tr/404.html
check "/tr/404.html is not a page (404)" '[ "$(status nftrdoc)" = 404 ]'
fetch nfdir /_next/
check "directory without index.html -> 404 (not 403)" '[ "$(status nfdir)" = 404 ] && grep -q "<html" "$TMP/nfdir.b"'
fetch nfasset /_next/static/does-not-exist.js
check "missing asset -> 404, not cached immutable" '[ "$(status nfasset)" = 404 ] && [[ "$(header nfasset cache-control)" != *immutable* ]]'

echo "caching"
asset="$(grep -o '/_next/static/[^"]*\.js' "$TMP/home.b" | head -n1)"
fetch asset "$asset"
check "asset $asset -> 200" '[ "$(status asset)" = 200 ]'
check "asset Cache-Control immutable, 1 year ($(header asset cache-control))" '[[ "$(header asset cache-control)" == *max-age=31536000* && "$(header asset cache-control)" == *immutable* ]]'
check "HTML Cache-Control revalidates ($(header home cache-control))" '[[ "$(header home cache-control)" == *max-age=0* ]]'
check "HTML has a validator (ETag or Last-Modified)" 'has_header home etag || has_header home last-modified'

echo "compression"
fetch gz / -H "Accept-Encoding: br, gzip"
check "HTML compressed ($(header gz content-encoding))" '[[ "$(header gz content-encoding)" =~ ^(gzip|br)$ ]]'
check "Vary: Accept-Encoding" '[[ "$(header gz vary)" == *Accept-Encoding* ]]'
fetch gzasset "$asset" -H "Accept-Encoding: gzip"
check "JS asset compressed" '[[ "$(header gzasset content-encoding)" =~ ^(gzip|br)$ ]]'

echo "security headers"
check "X-Content-Type-Options: nosniff" '[ "$(header home x-content-type-options)" = nosniff ]'
check "Referrer-Policy" 'has_header home referrer-policy'
check "Permissions-Policy" 'has_header home permissions-policy'
check "frame protection (X-Frame-Options / frame-ancestors)" 'has_header home x-frame-options && [[ "$(header home content-security-policy)" == *"frame-ancestors '"'"'none'"'"'"* ]]'
csp="$(header home content-security-policy)"
script_src="$(printf '%s' "$csp" | tr ';' '\n' | grep -E '^ *script-src ' || true)"
check "CSP script-src: self + hashes, no unsafe-inline/eval" '[[ "$script_src" == *"script-src '"'"'self'"'"' '"'"'sha256-"* && "$script_src" != *unsafe-* ]]'
check "CSP default-src/object-src/base-uri locked down" '[[ "$csp" == *"default-src '"'"'self'"'"'"* && "$csp" == *"object-src '"'"'none'"'"'"* && "$csp" == *"base-uri '"'"'self'"'"'"* ]]'
check "CSP has no unsafe-inline/unsafe-eval anywhere" '[[ "$csp" != *unsafe-* ]]'
check "CSP also on 404 responses" 'has_header nf content-security-policy'
check "no nginx version in Server header ($(header home server))" '! [[ "$(header home server)" =~ [0-9] ]]'

echo "indexing"
if [ "$SKIP_HOST_CHECKS" = 1 ]; then
  check "no X-Robots-Tag on $BASE (canonical)" '! has_header home x-robots-tag'
else
  fetch canon / -H "Host: $CANON"
  check "no X-Robots-Tag for Host: $CANON" '[ "$(status canon)" = 200 ] && ! has_header canon x-robots-tag'
  check "HSTS for Host: $CANON" '[[ "$(header canon strict-transport-security)" == max-age=* ]]'
  fetch preview / -H "Host: preview-abc123.sslip.io"
  check "X-Robots-Tag: noindex for a non-canonical Host" '[[ "$(header preview x-robots-tag)" == *noindex* ]]'
  check "no HSTS for a non-canonical Host" '! has_header preview strict-transport-security'
  fetch ip / -H "Host: 203.0.113.10"
  check "X-Robots-Tag: noindex for a bare IP Host" '[[ "$(header ip x-robots-tag)" == *noindex* ]]'
  fetch www "$deep?a=1" -H "Host: www.$CANON"
  check "www.$CANON -> 301 https://$CANON$deep?a=1" '[ "$(status www)" = 301 ] && [ "$(header www location)" = "https://$CANON$deep?a=1" ]'
fi

echo "machine-readable files (checked when present)"
optional() { # path expected-type-regex
  fetch opt "$1"
  local s re="$2"; s="$(status opt)"
  if [ "$s" = 404 ]; then printf '  skip  %s (not in this build)\n' "$1"; return; fi
  check "$1 -> 200 $(header opt content-type)" '[ "$s" = 200 ] && [[ "$(header opt content-type)" =~ $re ]]'
}
optional /sitemap.xml '^(application|text)/xml; charset=utf-8$'
optional /robots.txt '^text/plain; charset=utf-8$'
optional /feed.xml '^application/rss\+xml; charset=utf-8$'
optional /tr/feed.xml '^application/rss\+xml; charset=utf-8$'
optional /llms.txt '^text/plain; charset=utf-8$'
optional /index.txt '^text/plain; charset=utf-8$'

echo
echo "smoke-container: $pass passed, $fail failed"
exit "$fail"
