/**
 * One chat completion against the Inference Co-op gateway (OpenAI-compatible). Used by the
 * GitHub Actions automation that replaced the Mac Studio's Hermes jobs: the PR review
 * (`ai-review.yml`) and the weekly quality triage (`weekly-quality.yml`). The fixers run a coding
 * agent (opencode) against the same gateway instead; see those workflows.
 *
 *   npx tsx scripts/ai/coop-chat.ts <prompt-file> [<attachment-file> ...]
 *
 * The prompt file and every attachment are joined into one user message, attachments under a
 * "---- <name> ----" header. The reply's text goes to stdout, nothing else does.
 *
 * Env:
 *   COOP_API_KEY   required: the repo secret INFERENCE_COOP_KEY
 *   COOP_MODEL     default greenpt/glm-5.3-flash (all reviews and fixes run on it, Brandon 2026-12)
 *   COOP_BASE_URL  default https://gateway.inference.coop/v1
 *   COOP_MAX_INPUT_CHARS  attachments are cut to fit this many characters in total (default 150000)
 *   COOP_REASONING_EFFORT none | low | medium | high (default low). GLM-5.3-flash reasons before it
 *                  answers, and reasoning counts against max_tokens: at higher effort a 20 KB diff
 *                  can spend the whole budget thinking and return no answer.
 *
 * Fails loudly: a non-200, a timeout or an empty reply exits 1 with the reason on stderr. An
 * empty reply is never read as "no findings" (root CLAUDE.md, "Never cache uncertainty").
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

const API_KEY = process.env.COOP_API_KEY
const MODEL = process.env.COOP_MODEL || 'greenpt/glm-5.3-flash'
const BASE_URL = (process.env.COOP_BASE_URL || 'https://gateway.inference.coop/v1').replace(/\/$/, '')
const MAX_INPUT_CHARS = Number(process.env.COOP_MAX_INPUT_CHARS || 150_000)
const REASONING_EFFORT = process.env.COOP_REASONING_EFFORT || 'low'
const MAX_TOKENS = 16_000
const TIMEOUT_MS = 10 * 60 * 1000

function fail(message: string): never {
  console.error(`coop-chat: ${message}`)
  process.exit(1)
}

/** Joins the prompt and attachments, cutting attachments (not the prompt) to the size budget. */
function buildMessage(prompt: string, attachments: { name: string; text: string }[], maxChars: number): string {
  let budget = maxChars
  const parts = [prompt.trim()]
  for (const { name, text } of attachments) {
    const kept = text.slice(0, Math.max(0, budget))
    budget -= kept.length
    const cut = kept.length < text.length ? `\n[cut: ${text.length - kept.length} more characters not shown]` : ''
    parts.push(`---- ${name} ----\n${kept}${cut}`)
  }
  return parts.join('\n\n')
}

async function main() {
  const [promptFile, ...attachmentFiles] = process.argv.slice(2)
  if (!promptFile) fail('usage: coop-chat.ts <prompt-file> [<attachment-file> ...]')
  if (!API_KEY) fail('COOP_API_KEY is not set (repo secret INFERENCE_COOP_KEY)')

  const content = buildMessage(
    readFileSync(promptFile, 'utf8'),
    attachmentFiles.map((file) => ({ name: basename(file), text: readFileSync(file, 'utf8') })),
    MAX_INPUT_CHARS,
  )

  let response: Response
  try {
    response = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content }],
        max_tokens: MAX_TOKENS,
        temperature: 0.3,
        reasoning_effort: REASONING_EFFORT,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    fail(`request to ${BASE_URL} failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  const body = await response.text()
  if (!response.ok) fail(`HTTP ${response.status} from ${BASE_URL}: ${body.slice(0, 500)}`)

  let choice: { finish_reason?: string; message?: { content?: unknown } } | undefined
  try {
    choice = JSON.parse(body)?.choices?.[0]
  } catch {
    fail(`unparseable response: ${body.slice(0, 500)}`)
  }
  const text = choice?.message?.content
  if (choice?.finish_reason === 'length') fail(`${MODEL} hit max_tokens (${MAX_TOKENS}) before finishing its answer`)
  if (typeof text !== 'string' || text.trim() === '') fail(`empty reply from ${MODEL}: ${body.slice(0, 500)}`)
  process.stdout.write(text.trim() + '\n')
}

await main()
