#!/usr/bin/env bash
#
# Watch one pull request for the first human review activity, print it, and exit.
#
# Standard procedure after `gh pr create` (root CLAUDE.md, "Branches and pull
# requests"): read what the bots posted and triage it right away, then start this
# in the background. When it exits, its output arrives as a message in the session
# that opened the PR, so review feedback is triaged without anyone polling by
# hand. It also exits on its own when the PR is merged or closed.
#
# What counts as an event:
#   - a review, with its state (APPROVED / CHANGES_REQUESTED / COMMENTED)
#   - a conversation comment
#   - an inline (file-level) review comment — these only surface via the pulls API
#   - the PR leaving OPEN
#
# Only activity timestamped after this script started counts, so the clarifying
# comment the agent itself posts when opening the PR never triggers it. Bots
# (netlify, github-actions — deploy previews, QA, semantic-revert-check) are
# excluded on purpose: their feedback is triaged on the spot when the PR opens,
# not delivered later by this watcher.
#
# Needs `gh` authenticated against this repo. Polls once a minute.

set -uo pipefail

if [ $# -ne 1 ]; then
  echo "usage: $0 <pr-number>" >&2
  exit 2
fi

pr=$1

slug=$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null) || {
  echo "gh could not resolve the repo" >&2
  exit 2
}

# GitHub timestamps are the same ISO-8601 UTC shape, so text compare works.
started_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)

while true; do
  sleep 60

  state=$(gh pr view "$pr" --json state --jq .state 2>/dev/null) || continue
  if [ "$state" != "OPEN" ]; then
    echo "PR #$pr left OPEN: state is now $state."
    gh pr view "$pr" --json mergedAt,mergedBy,closedAt \
      --jq '"mergedBy: \(.mergedBy.login // "nobody")  mergedAt: \(.mergedAt // "never")  closedAt: \(.closedAt // "never")"'
    exit 0
  fi

  new_reviews=$(gh pr view "$pr" --json reviews \
    --jq "[.reviews[] | select(.submittedAt > \"$started_at\")] | length" 2>/dev/null) || continue
  new_comments=$(gh pr view "$pr" --json comments \
    --jq "[.comments[] | select(.createdAt > \"$started_at\" and (.author.login != \"netlify\") and (.author.login != \"github-actions\"))] | length" 2>/dev/null) || continue
  new_inline=$(gh api "repos/$slug/pulls/$pr/comments?per_page=100" \
    --jq "[.[] | select(.created_at > \"$started_at\" and (.user.login != \"netlify\") and (.user.login != \"github-actions\"))] | length" 2>/dev/null) || continue

  if [ "${new_reviews:-0}" = "0" ] && [ "${new_comments:-0}" = "0" ] && [ "${new_inline:-0}" = "0" ]; then
    continue
  fi

  echo "Human review activity on PR #$pr (reviews: $new_reviews, comments: $new_comments, inline: $new_inline):"
  if [ "${new_reviews:-0}" != "0" ]; then
    gh pr view "$pr" --json reviews \
      --jq ".reviews[] | select(.submittedAt > \"$started_at\") | \"REVIEW [\(.state)] by \(.author.login): \(.body)\""
  fi
  if [ "${new_comments:-0}" != "0" ]; then
    gh pr view "$pr" --json comments \
      --jq ".comments[] | select(.createdAt > \"$started_at\" and (.author.login != \"netlify\") and (.author.login != \"github-actions\")) | \"COMMENT by \(.author.login): \(.body)\""
  fi
  if [ "${new_inline:-0}" != "0" ]; then
    gh api "repos/$slug/pulls/$pr/comments?per_page=100" \
      --jq ".[] | select(.created_at > \"$started_at\" and (.user.login != \"netlify\") and (.user.login != \"github-actions\")) | \"INLINE by \(.user.login) on \(.path) (line \(.line // .original_line)): \(.body)\""
  fi
  exit 0
done
