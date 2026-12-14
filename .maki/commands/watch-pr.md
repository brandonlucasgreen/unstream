---
description: Watch a PR for human review feedback and handle it when it arrives
argument-hint: <pr-number>
---
Start `scripts/watch-pr.sh $ARGUMENTS` as a background task and end your turn. It polls PR $ARGUMENTS once a minute and exits on the first human review, comment, inline comment, or merge/closed — bot comments (netlify, github-actions) are excluded, and anything posted before it started does not count. When its output arrives, triage the review feedback: read it, decide the fix or the answer, and act; never let it sit. If it has not fired by the time the session is ending, stop the task.

If the PR was just opened, also triage the bot feedback now: `semantic-revert-check` fires on boilerplate lines (`try {`, closing braces) and is often a false positive, but verify it against the PR that added the flagged line before calling it one — intersect the PR's deleted lines with that PR's additions, and leave a clarifying comment on the PR thread when it is a false positive.
