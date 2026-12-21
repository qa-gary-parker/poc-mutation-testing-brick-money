#!/usr/bin/env bash
set -euo pipefail
f="$(dirname "$0")/../results/ci/run-46638316120.json"
jq -e '
  .runner.cpu == "AMD EPYC 9V45 96-Core Processor x 2"
  and .infectionSeconds == {"default": [95, 85], "with-uncovered": [85, 82]}
  and .jobSeconds == 377
' "$f" > /dev/null
