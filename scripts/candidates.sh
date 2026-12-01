#!/usr/bin/env bash
# Adds upstream-candidates/CandidateTest.php to the subject, then reruns Infection on the two files it targets.
# Writes results/upstream-candidates/. The subject is reset afterwards.
set -euo pipefail
SHA=93f145c6c9f5b58160e2967088e7e083722e28cc
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=$ROOT/results/upstream-candidates
FILES=src/Exception/UnknownCurrencyException.php,src/Context/CashContext.php

git -C "$ROOT/subject" checkout -q --force "$SHA"
git -C "$ROOT/subject" clean -qfdx -e vendor
cp "$ROOT/config/infection.json5" "$ROOT/subject/infection.json5"
cp "$ROOT/upstream-candidates/CandidateTest.php" "$ROOT/subject/tests/"
rm -rf "$OUT"; mkdir -p "$OUT"
cd "$ROOT/subject"

vendor/bin/phpunit --no-progress | sed -E "s#$ROOT#.#g" > "$OUT/test.txt"
run() { rm -f infection-log.json; php -d memory_limit=-1 "$ROOT/tools/vendor/bin/infection" --threads=max --no-progress --no-interaction --with-uncovered --filter="$FILES" "$@" > /dev/null 2>&1 || true; jq -c '.stats | {mutants: .totalMutantsCount, killed: .killedCount, survived: .escapedCount, noCoverage: .notCoveredCount}' infection-log.json; }

# Before: the same files without the candidate tests.
rm tests/CandidateTest.php
before=$(run)
cp "$ROOT/upstream-candidates/CandidateTest.php" tests/
after=$(run)
jq -n --argjson before "$before" --argjson after "$after" --arg files "$FILES" '{files: ($files | split(",")), before: $before, after: $after}' > "$OUT/summary.json"
rm -f infection-log.json
git -C "$ROOT/subject" clean -qfdx -e vendor
git -C "$ROOT/subject" checkout -q --force "$SHA"
cat "$OUT/summary.json"
