#!/usr/bin/env bash
# SSR State · © 2026 bugkachu. Made by bugkachu.
# Випуск нової версії: ./release.sh 0.5.0 "що змінилось"
# Піднімає версію в обох manifest.json, комітить, ставить тег і пушить. Колеги побачать «Є оновлення».
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
VER="${1:-}"; MSG="${2:-}"
if [[ ! "$VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then echo "Використання: ./release.sh 0.5.0 \"що змінилось\""; exit 1; fi
if [ -n "$(git status --porcelain --untracked-files=no -- . ':!manifest.json' ':!extension/manifest.json' | grep -v '^??' || true)" ] && [ -z "$MSG" ]; then
  echo "Є незакомічені зміни — додай опис другим аргументом, і вони увійдуть у реліз."; exit 1
fi
for f in manifest.json extension/manifest.json; do
  node -e "const fs=require('fs');const p='$f';const m=JSON.parse(fs.readFileSync(p));m.version='$VER';fs.writeFileSync(p,JSON.stringify(m,null,2)+'\n')"
done
git add -A
git commit -m "v$VER${MSG:+: $MSG}"
git tag "v$VER"
git push --follow-tags
echo "✓ Випущено v$VER — у колег з'явиться «Є оновлення» у вкладці SSR State."
