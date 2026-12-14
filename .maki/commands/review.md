---
description: Review a change against the rules that need judgment, not just tests
argument-hint: <branch-or-path>
---
Review $ARGUMENTS against the root `CLAUDE.md` and the area's own `CLAUDE.md`. Check, in this order:

1. **Security:** SSRF allowlist and `safeFetch`, the CORS helper for the endpoint type, RLS plus `REVOKE` from `PUBLIC, anon, authenticated`, `search_path` on SQL functions, no secrets in code or logs.
2. **Caching:** is a failed lookup being cached as a negative result? `shouldCache` / `failureTtlSeconds` on anything whose failure looks empty.
3. **One route, one renderer:** a URL that is server-rendered by an edge function must not also be client-rendered by the SPA.
4. **MCP first:** a new capability is a tool in `api/lib/tools/` backing an endpoint, or carries an `mcp:` exclusion reason.
5. **Area rules:** platform registry copies, search same-name merge copies, release ingest/dedup, feature flags served by the server.
6. **Legibility:** boring, explicit code that matches the surrounding file; no dead weight or speculative abstraction.

Report findings as file:line with the concrete fix. Do not edit files unless asked.
