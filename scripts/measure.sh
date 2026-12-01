#!/usr/bin/env bash
# Runs PHPUnit once and Infection twice for one scenario and writes results/<scenario>/.
# default:        brick/money's own suite, unchanged. Infection 0.35.13 skips code no test covers.
# with-uncovered: the same, with --with-uncovered. Uncovered code gets mutants, reported as NoCoverage.
set -euo pipefail
SCENARIO=${1:?usage: measure.sh default|with-uncovered}
RUNS=2
SHA=93f145c6c9f5b58160e2967088e7e083722e28cc
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=$ROOT/results/$SCENARIO
INFECTION=$ROOT/tools/vendor/bin/infection

git -C "$ROOT/subject" checkout -q --force "$SHA"
git -C "$ROOT/subject" clean -qfdx -e vendor
case "$SCENARIO" in
  default) FLAGS=() ;;
  with-uncovered) FLAGS=(--with-uncovered) ;;
  *) echo "unknown scenario $SCENARIO" >&2; exit 1 ;;
esac
cp "$ROOT/config/infection.json5" "$ROOT/subject/infection.json5"

[ "$(php -r 'echo ini_get("zend.assertions");')" = 1 ] || { echo "zend.assertions must be 1: assert() calls are mutated and killed only when enabled" >&2; exit 1; }
rm -rf "$OUT"; mkdir -p "$OUT"
clean() { sed -E "s#$ROOT#.#g; s#$HOME#~#g; s#/(private/)?(var|tmp)/[^ ]*/infection/#/tmp/infection/#g"; }

cd "$ROOT/subject"
vendor/bin/phpunit --no-progress 2>&1 | clean > "$OUT/test.txt" || { cat "$OUT/test.txt" >&2; exit 1; }

times=()
for i in $(seq "$RUNS"); do
  rm -f infection-log.json
  start=$(date +%s)
  php -d memory_limit=-1 "$INFECTION" --threads=max --no-progress --no-interaction ${FLAGS[@]+"${FLAGS[@]}"} 2>&1 | clean > "$OUT/infection-$i.txt" || true
  times+=($(( $(date +%s) - start )))
  jq '
    def slim(status): map({status: status, mutator: .mutator.mutatorName, file: (.mutator.originalFilePath | sub("^.*/subject/"; "")), line: .mutator.originalStartLine, diff: .diff});
    { stats: .stats,
      mutants: ((.escaped | slim("Survived")) + (.uncovered | slim("NoCoverage")) + (.timeouted | slim("Timeout")) + (.errored | slim("Error")))
        | sort_by(.file, .line, .mutator, .diff) }' infection-log.json > "$OUT/run-$i.json"
done
rm -f infection-log.json infection.json5

if ! diff -q "$OUT/run-1.json" "$OUT/run-2.json" >/dev/null; then
  echo "the $RUNS Infection runs differ, see $OUT/run-*.json" >&2; exit 1
fi

jq --arg scenario "$SCENARIO" --arg flags "${FLAGS[*]-}" --arg sha "$SHA" --argjson runs "$RUNS" '
  .stats as $s
  | { scenario: $scenario, subject: {repo: "brick/money", sha: $sha}, runs: $runs, infectionFlags: $flags,
      mutants: $s.totalMutantsCount, killed: $s.killedCount, timeout: $s.timeOutCount, survived: $s.escapedCount,
      noCoverage: $s.notCoveredCount, errors: $s.errorCount,
      msi: $s.msi, coveredMsi: $s.coveredCodeMsi, mutationCodeCoverage: $s.mutationCodeCoverage,
      survivedByMutator: (.mutants | map(select(.status == "Survived")) | group_by(.mutator) | map({key: .[0].mutator, value: length}) | sort_by(-.value, .key) | from_entries),
      survivedByFile: (.mutants | map(select(.status == "Survived")) | group_by(.file) | map({key: .[0].file, value: length}) | sort_by(-.value, .key) | from_entries),
      noCoverageByFile: (.mutants | map(select(.status == "NoCoverage")) | group_by(.file) | map({key: .[0].file, value: length}) | sort_by(-.value, .key) | from_entries) }' \
  "$OUT/run-1.json" > "$OUT/summary.json"
jq '.mutants' "$OUT/run-1.json" > "$OUT/mutants.json"
rm "$OUT/run-1.json" "$OUT/run-2.json"

jq -n --arg date "$(date +%F)" --arg php "$(php -r 'echo PHP_VERSION;')" --arg os "$(uname -sr) $(uname -m)" \
  --arg assertions "$(php -r 'echo ini_get("zend.assertions");')" --arg infection "$(php "$INFECTION" --version | sed -E 's/.*version //')" \
  --arg phpunit "$(composer show --working-dir="$ROOT/subject" phpunit/phpunit 2>/dev/null | awk '/^versions/{print $4}' | tr -d '*,')" \
  --arg cpu "$(sysctl -n machdep.cpu.brand_string 2>/dev/null || grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | xargs) x $(getconf _NPROCESSORS_ONLN)" \
  --arg times "${times[*]}" \
  '{date: $date, php: $php, zendAssertions: ($assertions | tonumber), infection: $infection, phpunit: $phpunit, os: $os, cpu: $cpu, infectionSeconds: ($times | split(" ") | map(tonumber)), note: "Local run. Quote run times only from CI."}' > "$OUT/env.json"

jq -r '"\(.scenario): \(.mutants) mutants, MSI \(.msi)%, covered MSI \(.coveredMsi)%, survived \(.survived), no coverage \(.noCoverage)"' "$OUT/summary.json"
