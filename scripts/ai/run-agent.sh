#!/bin/bash
# run-agent.sh — runs the opencode coding agent once, on the Inference Co-op, in the current
# checkout. Used by the fixers in ai-review.yml and dependency-fix.yml; the agent edits the working
# tree and the workflow decides what to commit.
#
#   bash scripts/ai/run-agent.sh <prompt-file> <context-file>
#
# The context file (review findings, failing logs) is appended to the prompt, cut to its last
# MAX_CONTEXT_CHARS characters so the message fits one command-line argument. The agent's reply
# goes to stdout. Exits nonzero when the agent fails or times out.
#
# Env: INFERENCE_COOP_KEY (required), COOP_MODEL (default greenpt/glm-5.3-flash),
#      AGENT_TIMEOUT (seconds, default 1500).
set -euo pipefail
PROMPT_FILE="$1"
CONTEXT_FILE="$2"
MODEL="${COOP_MODEL:-greenpt/glm-5.3-flash}"
MAX_CONTEXT_CHARS=60000

[ -n "${INFERENCE_COOP_KEY:-}" ] || { echo "run-agent: INFERENCE_COOP_KEY is not set" >&2; exit 1; }

# The Co-op provider, as on the Mac Studio. The key stays in the environment, never in the file.
# Edits and shell commands are allowed (an ephemeral runner, and nothing here holds a write
# token); web fetches are not, so the agent can't be steered to fetch and act on outside text.
CONFIG="$(mktemp -d)/opencode.json"
cat > "$CONFIG" <<EOF
{
  "\$schema": "https://opencode.ai/config.json",
  "model": "coop/$MODEL",
  "provider": {
    "coop": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Co-op",
      "options": { "baseURL": "https://gateway.inference.coop/v1", "apiKey": "{env:INFERENCE_COOP_KEY}" },
      "models": { "$MODEL": { "name": "$MODEL" } }
    }
  },
  "permission": { "edit": "allow", "bash": "allow", "webfetch": "deny" },
  "share": "disabled",
  "autoupdate": false
}
EOF

MESSAGE="$(cat "$PROMPT_FILE")

---- context ----
$(tail -c "$MAX_CONTEXT_CHARS" "$CONTEXT_FILE")"

OPENCODE_CONFIG="$CONFIG" timeout "${AGENT_TIMEOUT:-1500}" \
  opencode run --model "coop/$MODEL" --dir "$PWD" "$MESSAGE"
