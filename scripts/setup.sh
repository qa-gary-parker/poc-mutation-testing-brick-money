#!/usr/bin/env bash
# Clones brick/money at the pinned commit into subject/ and installs its locked dependencies and Infection.
set -euo pipefail
SHA=93f145c6c9f5b58160e2967088e7e083722e28cc
cd "$(dirname "$0")/.."

if [ ! -d subject/.git ]; then
  git init -q subject
  git -C subject remote add origin https://github.com/brick/money
fi
git -C subject fetch -q --depth 1 origin "$SHA"
git -C subject checkout -q --force "$SHA"
git -C subject clean -qfdx -e vendor
[ "$(git -C subject rev-parse HEAD)" = "$SHA" ]

composer install --working-dir=subject --no-interaction --no-progress --prefer-dist
composer install --working-dir=tools --no-interaction --no-progress --prefer-dist
