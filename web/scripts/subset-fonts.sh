#!/bin/sh
# Rebuilds the Turkish latin-ext subsets in src/app/_shared/fonts/ from the
# full latin-ext files (Ğ ğ İ Ş ş and the lira sign ₺; ı is in `latin`). The outputs are committed:
# the build runs offline and without Python. Needs fonttools and brotli:
#   python3 -m venv /tmp/fv && /tmp/fv/bin/pip install fonttools brotli
#   PATH=/tmp/fv/bin:$PATH sh scripts/subset-fonts.sh
# The unicode-range in src/app/_shared/fonts.ts must stay in sync (U+011E-011F, U+0130, U+015E-015F, U+20BA);
# src/app/_shared/__tests__/font-budget.test.ts checks the files exist and stay small.
set -e
cd "$(dirname "$0")/../src/app/_shared/fonts"
for f in inter source-serif-4; do
  pyftsubset "$f-latin-ext.woff2" --unicodes="U+011E-011F,U+0130,U+015E-015F,U+20BA" --flavor=woff2 \
    --layout-features='*' --no-hinting --output-file="$f-latin-ext-tr.woff2"
done
