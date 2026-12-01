#!/bin/bash
# security-pass.sh — security pass for the repo. Runs on every PR (.github/workflows/qa.yml).
# Prints a report; exit 1 when there are new findings, 0 when clean.
# Non-mutating: never installs/upgrades/merges.
# Findings listed in scripts/qa/baseline.txt are reported as KNOWN and don't fail the pass.
#
# Env:
#   UNSTREAM_REPO  the checkout to scan (default: the one this script is in)
#   QA_BASE_SHA    PR mode: the commit the PR is measured against. Set, the pass judges only what
#                  the PR changes — the secret scan covers QA_BASE_SHA..HEAD, npm audit runs only
#                  when the PR touches a package.json or the lockfile, and the lockfile-age check
#                  is skipped. Those three depend on the calendar and on advisories published
#                  since, so on a PR they'd fail changes that didn't cause them. Unset, it's the
#                  standing check: last 30 days of commits, always audit, lockfile age.
set -u
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="${UNSTREAM_REPO:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
BASELINE="${QA_BASELINE:-$SCRIPT_DIR/baseline.txt}"
BASE_SHA="${QA_BASE_SHA:-}"
cd "$REPO" || { echo "repo missing"; exit 2; }
if [ -n "$BASE_SHA" ]; then
  git cat-file -e "$BASE_SHA^{commit}" 2>/dev/null || { echo "base commit $BASE_SHA not in this checkout (fetch more history)"; exit 2; }
  echo "PR mode: judging changes since $(git rev-parse --short "$BASE_SHA")"
fi

FAIL=0
FINDINGS=""
is_known() { [ -f "$BASELINE" ] && sed -e 's/#.*//' -e 's/[[:space:]]*$//' "$BASELINE" | grep -qxF "$1"; }
# flag <key> <message>
flag() {
  if is_known "$1"; then FINDINGS="$FINDINGS\nKNOWN: $2 [$1]"
  else FINDINGS="$FINDINGS\nFINDING: $2 [$1]"; FAIL=1; fi
}

echo "=== npm audit (prod deps only) ==="
# high_vulns <dir>: the packages with high/critical advisories, one per line, read from the
# lockfile alone. Fails when the audit gives no parseable result (network, registry), so a
# missing answer is never read as "none".
high_vulns() {
  (cd "$1" && npm audit --omit=dev --package-lock-only --json 2>/dev/null) | python3 -c "
import json, sys
d = json.load(sys.stdin)
if 'vulnerabilities' not in d: raise SystemExit(1)
for name, v in sorted(d['vulnerabilities'].items()):
    if v.get('severity') in ('critical', 'high'): print(name)
"
}
AUDIT_ERROR="npm audit failed to run — results unknown, re-run: npm audit --omit=dev"
if [ -n "$BASE_SHA" ] && ! git diff --name-only "$BASE_SHA" HEAD | grep -qE '(^|/)package(-lock)?\.json$'; then
  echo "skipped: this PR doesn't change dependencies"
elif ! VULNS=$(high_vulns .); then
  flag "security:audit-error" "$AUDIT_ERROR"
else
  echo "high/critical: $(printf '%s' "$VULNS" | grep -c .) ${VULNS:+($(echo $VULNS))}"
  if [ -n "$BASE_SHA" ]; then
    # On a PR, only advisories the PR brings in count. Ones already on the base commit
    # were published against code that's already merged; the standing run reports those.
    BASE_DIR=$(mktemp -d)
    git show "$BASE_SHA:package.json" > "$BASE_DIR/package.json"
    git show "$BASE_SHA:package-lock.json" > "$BASE_DIR/package-lock.json"
    if BASE_VULNS=$(high_vulns "$BASE_DIR"); then
      VULNS=$(comm -23 <(printf '%s\n' "$VULNS" | sed '/^$/d') <(printf '%s\n' "$BASE_VULNS" | sed '/^$/d'))
      echo "already on the base commit (not this PR's): $(echo ${BASE_VULNS:-none})"
    else
      flag "security:audit-error" "$AUDIT_ERROR"
      VULNS=""
    fi
    rm -r "$BASE_DIR"
  fi
  N=$(printf '%s' "$VULNS" | grep -c .)
  [ "$N" -gt 0 ] && flag "security:audit-high" "$N high/critical npm advisories (prod deps): $(echo $VULNS) — run: npm audit --omit=dev"
fi

echo "=== secret scan ==="
if command -v gitleaks >/dev/null 2>&1; then
  # On a PR, just its commits. Otherwise the last 30 days, which overlaps a weekly cadence so a
  # missed run leaves no gap. --redact keeps secret values out of this output (it's public CI log).
  if [ -n "$BASE_SHA" ]; then RANGE="$BASE_SHA..HEAD"; else RANGE="--since=30.days.ago"; fi
  REPORT=$(mktemp)
  gitleaks git . --log-opts="$RANGE" --redact --no-banner --log-level error \
    --report-format json --report-path "$REPORT" --exit-code 0
  LEAKS=$(python3 - "$REPORT" <<'EOF'
import json, sys
try:
    leaks = json.load(open(sys.argv[1]))
except Exception:
    print("ERROR"); raise SystemExit
for l in leaks or []:
    # Key on rule + file (not commit/line) so a baseline entry survives unrelated edits.
    print(f"{l['RuleID']}:{l['File']}\t{l['RuleID']} in {l['File']}:{l['StartLine']} (commit {l['Commit'][:8]}, {l['Date'][:10]})")
EOF
)
  rm -f "$REPORT"
  if [ "$LEAKS" = "ERROR" ]; then
    flag "security:gitleaks-error" "gitleaks failed to produce a report"
  else
    echo "gitleaks: $(printf '%s' "$LEAKS" | grep -c . ) finding(s) in commits $RANGE"
    while IFS="$(printf '\t')" read -r fp desc; do
      [ -n "$fp" ] && flag "security:secret:$fp" "possible secret committed: $desc"
    done <<< "$LEAKS"
  fi
else
  # Fallback for machines without gitleaks (CI always has it): basic patterns over files added
  # or modified in the last 30 commits.
  echo "gitleaks not installed — basic pattern scan (brew install gitleaks for the full scan)"
  COMMITTED=$(git log --diff-filter=AM --name-only --pretty=format: -30 2>/dev/null | sort -u | grep -E "\.(ts|tsx|js|json|toml|env|yml|yaml|sh)$" | while read -r f; do
    [ -f "$f" ] && grep -lE "sk_live_[A-Za-z0-9]{20}|rk_live_[A-Za-z0-9]{20}|whsec_[A-Za-z0-9]{20}|sbp_[A-Za-z0-9]{20}|ghp_[A-Za-z0-9]{20}|AIza[A-Za-z0-9_-]{30}|xoxb-[A-Za-z0-9-]{10}" "$f" 2>/dev/null
  done | sort -u)
  for f in $COMMITTED; do flag "security:secret-pattern:$f" "secret-looking string in recently changed file $f"; done
fi

echo "=== dependency age (lockfile fresh?) ==="
LOCK_AGE=$(( $(date +%s) - $(git log -1 --format=%ct package-lock.json 2>/dev/null || echo 0) ))
echo "package-lock.json last touched $((LOCK_AGE/86400)) days ago"
if [ -n "$BASE_SHA" ]; then
  echo "(not checked on a PR)"
elif [ "$LOCK_AGE" -gt 7776000 ]; then
  flag "security:lockfile-stale" "package-lock.json >90 days stale — refresh deps"
fi

echo "=== uncommitted changes (informational) ==="
DIRTY=$(git status --porcelain | grep -v "^??" | head -5)
if [ -n "$DIRTY" ]; then echo "$DIRTY"; else echo "none"; fi

echo "=== netlify.toml CSP sanity ==="
grep -q "Content-Security-Policy" netlify.toml || flag "security:csp-missing" "CSP header missing from netlify.toml"
grep -q "unsafe-eval" netlify.toml && flag "security:csp-unsafe-eval" "'unsafe-eval' present in CSP"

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
