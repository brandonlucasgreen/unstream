#!/bin/bash
# perf-pass.sh — performance pass for the web app. Runs on every PR (.github/workflows/qa.yml).
# Builds the app (`npm run build`; writes apps/web/dist and the generated feeds) and checks
# gzipped bundle budgets, growth against a previous build, and image sizing.
# Prints "clean" + exit 0, or findings + exit 1. Findings listed in scripts/qa/baseline.txt
# are reported as KNOWN and don't fail the pass.
#
# Env:
#   UNSTREAM_REPO     the checkout to build and measure (default: the one this script is in)
#   QA_PREV_METRICS   metrics JSON from an earlier build to compare against (optional; on a PR,
#                     the PR's base commit)
#   QA_METRICS_OUT    where to write this run's metrics JSON (default /tmp/qa-perf-metrics.json)
set -u
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="${UNSTREAM_REPO:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
BASELINE="${QA_BASELINE:-$SCRIPT_DIR/baseline.txt}"
cd "$REPO" || { echo "repo missing"; exit 2; }

# Budgets, gzipped (what users actually download). "Initial" = the JS and CSS that
# index.html loads up front; lazy route chunks only load when visited.
BUDGET_INITIAL_GZ_KB=170   # initial JS+CSS
# Any single lazy JS chunk. The initial files are exempt: the initial budget already covers
# them, and a per-file limit on the entry chunk can be met by splitting it (React into its
# own file, say) without any page loading faster (Brandon, 2026-11-30).
BUDGET_CHUNK_GZ_KB=140
# Growth of the initial load against QA_PREV_METRICS. On a PR that's the base commit, so this
# is "what this PR adds", and it fails at 5 KB gz whatever the percentage: one change adding
# that much to every first visit should be a decision, not an accident. To accept it, raise
# this in the PR that needs it and say why.
GROWTH_PCT=0               # flag initial-load growth above this % ...
GROWTH_MIN_KB=5            # ...when it's also at least this many KB

FAIL=0
FINDINGS=""
is_known() { [ -f "$BASELINE" ] && sed -e 's/#.*//' -e 's/[[:space:]]*$//' "$BASELINE" | grep -qxF "$1"; }
# flag <key> <message>
flag() {
  if is_known "$1"; then FINDINGS="$FINDINGS\nKNOWN: $2 [$1]"
  else FINDINGS="$FINDINGS\nFINDING: $2 [$1]"; FAIL=1; fi
}

BUILD_LOG=$(mktemp)

echo "=== building ==="
# Use npm from PATH when present (CI, interactive shells); fall back to a login shell so
# cron-style launches still pick up nvm.
if command -v npm >/dev/null 2>&1; then
  (cd "$REPO" && npm run build) >"$BUILD_LOG" 2>&1
else
  bash -lc 'cd "$1" && npm run build' _ "$REPO" >"$BUILD_LOG" 2>&1
fi
BUILD_STATUS=$?
if [ $BUILD_STATUS -ne 0 ]; then
  echo "BUILD FAILED — tail of log:"
  tail -25 "$BUILD_LOG"
  echo "FINDING: build failed [perf:build-failed]"
  exit 1
fi
echo "build ok ($(grep -c '' "$BUILD_LOG") log lines)"

echo "=== bundle sizes (gzipped) ==="
DIST="$REPO/apps/web/dist"
[ -f "$DIST/index.html" ] || { echo "dist/index.html missing"; echo "FINDING: build produced no dist/index.html [perf:build-failed]"; exit 1; }

# Python measures and prints the report; lines starting with FLAG<TAB> become findings.
BUNDLE=$(python3 - "$DIST" "${QA_PREV_METRICS:-}" "${QA_METRICS_OUT:-/tmp/qa-perf-metrics.json}" \
  "$BUDGET_INITIAL_GZ_KB" "$BUDGET_CHUNK_GZ_KB" "$GROWTH_PCT" "$GROWTH_MIN_KB" <<'EOF'
import gzip, json, pathlib, re, sys
dist, prev_path, out_path = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
b_init, b_chunk, g_pct, g_min = map(float, sys.argv[4:8])

def kb(path):
    data = path.read_bytes()
    return len(data) / 1024, len(gzip.compress(data, 6)) / 1024

html = (dist / "index.html").read_text()
# Everything index.html pulls from /assets up front: entry module, modulepreloads, stylesheets.
initial = sorted(set(re.findall(r'(?:src|href)="/(assets/[^"]+\.(?:js|css))"', html)))
init_raw = init_gz = 0
print("initial load:")
for rel in initial:
    raw, gz = kb(dist / rel)
    init_raw += raw; init_gz += gz
    print(f"  {gz:6.0f} KB gz ({raw:4.0f} KB raw)  {pathlib.Path(rel).name}")
print(f"  {init_gz:6.0f} KB gz total (budget {b_init:.0f} KB)")

chunks = sorted(((kb(p), p.name) for p in (dist / "assets").glob("*.js")), key=lambda c: -c[0][1])
all_gz = sum(c[0][1] for c in chunks) + sum(kb(p)[1] for p in (dist / "assets").glob("*.css"))
print(f"all JS+CSS: {all_gz:.0f} KB gz across {len(chunks)} JS chunks (informational)")
print("largest chunks:")
for (raw, gz), name in chunks[:5]:
    print(f"  {gz:6.0f} KB gz ({raw:4.0f} KB raw)  {name}")

if init_gz > b_init:
    print(f"FLAG\tperf:initial-budget\tinitial load {init_gz:.0f} KB gz > {b_init:.0f} KB budget")
initial_names = {pathlib.Path(rel).name for rel in initial}
for (raw, gz), name in chunks:
    if gz > b_chunk and name not in initial_names:
        stem = re.sub(r"-[A-Za-z0-9_-]{8}$", "", name.rsplit(".", 1)[0])  # drop Vite's content hash
        print(f"FLAG\tperf:chunk-budget:{stem}\tJS chunk {name} is {gz:.0f} KB gz > {b_chunk:.0f} KB budget")

prev = None
if prev_path:
    try:
        prev = json.loads(pathlib.Path(prev_path).read_text())
    except (OSError, ValueError):
        pass
if prev and "initial_gz_kb" in prev:
    delta = init_gz - prev["initial_gz_kb"]
    pct = 100 * delta / prev["initial_gz_kb"] if prev["initial_gz_kb"] else 0
    print(f"vs {prev.get('commit', '?')} ({prev.get('date', '?')}): {delta:+.1f} KB gz ({pct:+.1f}%) initial load")
    if delta >= g_min and pct > g_pct:
        print(f"FLAG\tperf:initial-growth\tinitial load grew {delta:+.0f} KB gz ({pct:+.0f}%) since {prev.get('commit', '?')} "
              f"({prev['initial_gz_kb']:.0f} → {init_gz:.0f} KB)")
else:
    print("growth: no previous metrics to compare against")

import datetime, subprocess
commit = subprocess.run(["git", "-C", str(dist.parent), "rev-parse", "--short", "HEAD"],
                        capture_output=True, text=True).stdout.strip()
pathlib.Path(out_path).write_text(json.dumps({
    "date": datetime.date.today().isoformat(), "commit": commit,
    "initial_gz_kb": round(init_gz, 1), "initial_raw_kb": round(init_raw, 1),
    "all_gz_kb": round(all_gz, 1),
    "chunks": [{"name": n, "gz_kb": round(g, 1), "raw_kb": round(r, 1)} for (r, g), n in chunks],
}, indent=1))
EOF
)
[ $? -ne 0 ] && { echo "$BUNDLE"; echo "FINDING: bundle measurement failed [perf:measure-failed]"; exit 1; }
echo "$BUNDLE" | grep -v "^FLAG$(printf '\t')"
while IFS="$(printf '\t')" read -r tag key msg; do
  [ "$tag" = "FLAG" ] && flag "$key" "$msg"
done <<< "$BUNDLE"

echo "=== lazy-load coverage (informational) ==="
LAZY=$(grep -rhE "(lazy|lazyWithRetry)\(\s*\(\)\s*=>\s*import\(" "$REPO/apps/web/src" --include=*.ts --include=*.tsx 2>/dev/null | grep -vcE "^\s*(//|\*)")
echo "lazy-loaded imports: ${LAZY:-0}"

echo "=== images without width/height (CLS risk) ==="
# An <img> counts as sized if it has width=/height= attrs, an aspect-* class, or a fixed
# Tailwind height AND width (h-*/w-* or size-*, excluding *-auto) on the same line.
CLS=$(grep -rn "<img " "$REPO/apps/web/src/components" "$REPO/apps/web/src/pages" 2>/dev/null \
  | grep -vE "width=|height=|aspect-" | grep -v "\.test\." \
  | grep -vE ':[0-9]+:[[:space:]]*(//|\*|/\*|\{/\*)' \
  | awk '{
      n = split($0, t, /[ "`{}]+/); h = 0; w = 0
      for (i = 1; i <= n; i++) {
        if (t[i] ~ /^size-/ && t[i] != "size-auto") { h = 1; w = 1 }
        if (t[i] ~ /^h-/ && t[i] != "h-auto") h = 1
        if (t[i] ~ /^w-/ && t[i] != "w-auto") w = 1
      }
      if (!(h && w)) print
    }' | sed "s|^$REPO/||" | head -25 || true)
if [ -n "$CLS" ]; then
  echo "$CLS"
  for f in $(echo "$CLS" | cut -d: -f1 | sort -u); do
    flag "perf:cls:$f" "img without sizing constraints in $f (CLS risk; see lines above)"
  done
else
  echo "none"
fi

if [ -n "$FINDINGS" ]; then
  echo ""
  echo "=== FINDINGS ==="
  printf '%b\n' "$FINDINGS" | sed '/^$/d'
fi
if [ "$FAIL" = 0 ]; then
  echo "clean"
  exit 0
fi
exit 1
