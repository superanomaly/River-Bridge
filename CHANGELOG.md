# Changelog
All notable changes to this project are documented here. The format follows Keep a Changelog;
versions follow SemVer.
## [2.4.0] — 2026-12-31
1M default context window for DeepSeek & Kimi, aligned reasoning/thinking, and safe model switching across accounts/providers.
### Added & fixed
- **Default 1,000,000-token context window for DeepSeek and Kimi** (`src/gateway/model-defaults.js`): when a request omits `context_window` and `gatewayContextWindow` is 0, the gateway uses 1M for prompt trimming, reports it in `GET /v1/models` (`context_window`) and `x_river_pilot.context_window`, and applies it to the River Pilot thread (`act set_model contextWindow:=1000000`) **immediately after the thread is created** (before `wait`), not after the reply.
- **Bug fixed**: switching model/effort on an existing thread sent `act set_model` without `contextWindow`, so River Pilot cleared the thread's context window (back to `null`). The patch now always includes `contextWindow` when a value applies; the next request without `context_window` returns the thread to the 1M default.
- **Bug fixed**: a thread state created without a mapped model (`model: null`) could not be moved to an explicit model because of the `state.model && ...` condition; it is now a direct comparison.
- Aliases `rp`/`river-pilot`/`openai-gateway` use River Pilot's active default model (`backend model_route`, cached), so the 1M default also applies to aliases; if `model_route` fails → fallback without a context window.
- Explicit `context_window` > `gatewayContextWindow` > model default. Effort/thinking (`reasoning_effort`, `reasoning.effort`, `thinking`, `rp.effort`) are mapped to levels supported by the model (`medium` → `high` on `low/high/max`).
- `rp models` shows a **CONTEXT** column (`1M`); the OpenCode example in `README` includes `"reasoning": true` (Thinking block + effort selector) and documents multi-account/provider support.
- `tests/context.test.js` (11 tests): model defaults, `/v1/models` context_window, application before wait, explicit/config overrides, rp alias + failed modelRoute, multi-account/provider (list + routing + model switching on the same thread), legacy `model: null` state.
- Verified live against River Pilot: DeepSeek & Kimi threads `contextWindow: 1000000`, reasoning+content streaming for both (Kimi 9 reasoning deltas), switching DeepSeek ↔ Kimi on the same thread kept 1M, explicit `context_window: 200000` then back to 1M, `thinking` budget 4096 → effort high, 2 parallel users → 2 threads at 1M.
## [2.3.0] — 2026-12-31
Streaming reasoning + incremental content for OpenAI-compatible clients (OpenCode, etc.).
### Added
- **Reasoning is streamed**: while the River Pilot thread works, the gateway polls the transcript (`transcript_page`) every `gatewayStreamPollMs` (default 250 ms, `0` = off) and sends incremental `delta.reasoning_content` for `reasoning` items, followed by incremental `delta.content` for `assistant` items. Non-stream: `message.reasoning_content`; `/v1/responses`: `reasoning` items + `response.reasoning_summary_text.delta` / `response.output_text.delta` events.
- New modules: `src/gateway/stream-poller.js` (transcript poller → deltas), `src/gateway/delta-stream.js` (holds content while it might be tool-call JSON; `holdAlways` for required `tool_choice`; `max_tokens` safety boundary), `src/gateway/sse.js` (Chat/Completions/Responses SSE sessions with reconciliation of remaining deltas at the end).
- `gatewayStreamPollMs` in config (0–5000 ms, default 250).
- Streaming `/v1/completions` also sends text incrementally; upstream errors inside streams are now redacted (generic message + ref) like non-stream responses.
- `tests/streaming.test.js` (7 tests): delta emitter, transcript poller, incremental reasoning+content streaming, `max_completion_tokens`/tools, `gatewayStreamPollMs=0`, Responses reasoning.
- Verified with real OpenCode (`opencode run --thinking`): `Thinking:` appears from `reasoning_content`, stream closed with `[DONE]` + usage.
## [2.2.0] — 2026-12-31
Architecture refactor: one module per responsibility, source without comments, lint + formatter.
### Split up (SRP, clear module boundaries)
- `src/gateway.js` (1,800+ lines) → `src/gateway/*.js`: effort, prompt, tokens, thread-map, usage-log, storage, http, security, rate-limit, locks, settings, routing, threads, conversation, completion, payloads, usage-record, routes, server. `src/gateway.js` is now a public barrel (stable import contract).
- `bin/rp.js` (1,100+ lines) → `src/cli/`: args, io, context, help, version, registry, doctor, `commands/*` per domain (conversation, threads, models, needs, board, runtime, lowlevel, gateway, utility). The `bin/rp.js` entry is now 41 lines.
- `src/config.js` → `src/paths.js` + `src/exe.js` + `src/river-config.js` (re-exported from config so old imports keep working).
- `src/index.js` uses `createClient` from `src/factory.js` (single source of client creation).
- `src/harness.js`: `windowsCommandLine`, `promptTooLong` helpers, centralized approval id collection; `src/proc.js`: shared stdout/stderr collector; `src/format.js` & `src/views.js`: column width constants, character width range tables.
- Dependency direction: CLI → gateway → domain; gateway modules do not import CLI/client/harness (harness is injected).
### Behavior fixes
- `rp new --stdin` / `rp send --stdin` and `@file` now actually work (the helpers existed but were never called from the commands).
- `rp new`, `rp model --effort`, `rp effort` validate the effort level in the CLI (UsageError before calling River Pilot).
- `--context-window` must be an integer > 0.
- `setConfigValue`/`unsetConfigValue` refuse to overwrite a config file whose JSON is broken (previously silently overwritten with an empty object).
- `ThreadMap`/`UsageLog` validate entries on read and report read/parse errors through `onError` → `server.errors` (no longer swallowed silently).
- `readRiverConfigSummary` only returns `null` for a missing file; other errors are thrown.
- `rp last`/`rp chief "message"` no longer call `chief` needlessly when sending a message.
- The `install.mjs` fallback wrapper uses correct shell single quoting (paths with `"`/`$`/`'`).
- CLI stdin (`rp exec --stdin`, `rp call -`, `rp new/send --stdin`/`-`) is read as a stream, not with `readFileSync(0)`: on Linux/Node 20+ `readFileSync(0)` can throw `EAGAIN` on a pipe and was previously treated as empty stdin, silently bypassing the 1 MiB limit; large stdin is now always rejected with a clear message.
### Style & tooling
- All comments removed from source code (shebangs kept); documentation lives in README, `rp --help`, and `docs/`.
- `scripts/lint.mjs` (replaces `scripts/check.mjs`): `node --check`, no comments, no tabs/trailing whitespace/CRLF, final newline, at most one blank line, no `console.*` in `src/`, gateway module boundaries, no circular imports.
- `scripts/format.mjs`: LF, no trailing whitespace, at most one blank line, final newline (`--check` for CI).
- `tests/cli.test.js` (7 tests): arguments, `@file`, command registry, CLI context; 103 tests total.
- CI: `npm run lint`, `npm run format:check`, `npm test` on Node 18/20/22/24 × Windows/Linux; uses `actions/checkout@v7` and `actions/setup-node@v7` (node24 runtime, no deprecation warnings).
## [2.1.0] — 2026-12-31
Security hardening, API contract fixes, state reliability, and quality — results of an audit of
47 findings (`docs/audit-2026-12-31.md`).
### Security (Phase 0)
- `rp serve` is now **key-mandatory**: refuses to run without `gatewayApiKey`/`GATEWAY_API_KEY`/`--key`/`--gen-key`.
  Explicit `--no-auth` is only allowed for loopback; binding a non-loopback `--host` without a key is rejected.
- Cross-origin/CSRF requests are rejected: POST requires `Content-Type: application/json`, foreign/`null` `Origin` is rejected,
  non-loopback `Host` is rejected unless allowlisted (`gatewayAllowedHosts`/`gatewayAllowedOrigins`), CORS is no longer `*`.
- `thread_id`/`X-RP-Thread` only accepts threads recorded by the gateway (others `400 invalid_request`, unless `gatewayAllowExternalThreads`).
- `rp.cwd` is limited to `gatewayCwd`/`gatewayAllowedCwds`; `rp.branch`/`rp.worktree`/`rp.flags` require `gatewayAllowOverrides`.
- Keys are masked in `rp config show` and `rp key show --json` (only `--reveal` shows them in full); mode `600` on POSIX.
- `rp doctor`: Chief of Staff is informational only (does not fail if renamed/retired).
### API contract (Phase 1)
- Validation for `model` (`404 model_not_found`) and `reasoning_effort` (`400`); effort is mapped to the nearest level supported by the model.
- `model`/`effort` changes on existing threads are applied via `setModel` before `send`.
- The `developer` role is treated as `system` in Chat Completions (consistent with Responses).
- `/v1/completions` supports `stream: true` (SSE + `[DONE]`); all SSE responses send headers immediately + a 15 s heartbeat.
- `max_output_tokens` → Responses `status: "incomplete"` + `incomplete_details.reason: "max_output_tokens"`.
- Thread timeout → `504 gateway_timeout` (not `finish_reason: "length"`); the thread is marked busy (`409`).
- Upstream errors → generic `502 upstream_error` + `x_river_pilot.ref` (details only go to internal logs).
### State & concurrency (Phase 2)
- Per-thread locks normalized across `key:` and `thread:` → no duplicate `thread send` for the same thread.
- `ThreadMap` cache + atomic writes + `prune()`; `UsageLog` rotates to `.1` when exceeding the limit (10 MiB).
- A `context_window` rejected by the model on a new thread → `400` (no longer swallowed).
- Rate limit (`gatewayRateLimitPerMin`, default 120/minute) + `Retry-After`, concurrent request limit (`gatewayMaxConcurrent`, default 64).
- Body > 10 MiB → `413` JSON; shutdown closes keep-alive/SSE connections (`closeAllConnections`, header/keep-alive timeouts).
- Config validation (`validateConfig`/`validateValue`) with warnings; atomic config writes; `RP_CONFIG` relocates state.
### Prompt, tokens, tools, CLI (Phase 3)
- Long prompts are sent via **stdin** (`thread new/send … -`) — no more `ENAMETOOLONG`; 1 MiB guard before spawn.
- `trimMessages` truncates the last message exceeding the budget (marker `[truncated]`), without splitting surrogate pairs.
- `parseToolCalls` only accepts complete JSON with registered tool names & valid arguments; `tool_choice: "required"` forces one retry then `422 tool_call_required`.
- `rp new`/`rp send` accept `--stdin` and `@file`.
- Global CLI flags stop at `--`; `--json`/`--target` are inserted before `--` (they do not leak into child commands).
- `rp exec` on Windows joins multiple arguments into one safe PowerShell command line (previously a River Pilot parse error); `rp exec --stdin`/`rp call -` are limited to 1 MiB with a clear message.
- `approveRequest` refuses to guess when >1 requests are pending (requires `--request`).
### Quality & documentation (Phase 4)
- `format.js`: code-point/CJK-aware display width, surrogate-safe `clip`; user content is not ASCII-fied.
- `proc.js`: output size limit (`maxOutputBytes`) + `truncated` status.
- `scripts/install.mjs`: backs up an old `rp`, safe escaping, path validation; `LICENSE` (MIT), `CHANGELOG.md`, `.github/workflows/ci.yml`, `npm run lint`.
- README aligned with actual behavior; `docs/audit-2026-12-31.md` contains the audit & remediation plan.
## [2.0.0] — 2026-12-31
- Python → pure Node.js port (zero dependencies, ESM, Node ≥ 18.17).
- OpenAI-compatible gateway: `/v1/chat/completions`, `/v1/responses`, `/v1/completions`, `/v1/models`, `/v1/usage`, `/v1/threads`, `/health`.
- Function calling, SSE streaming + usage, `context_window`/`max_tokens`, reasoning `low|medium|high|max`, token logging `.rp/usage.jsonl`, per-user thread map concurrency.
- All config/state moved to `<working folder>/.rp/`.
## [1.0.0] — 2026-12-31
- Initial release: `rp` CLI (Python) + wrapper API around `river-pilot cli --json`.
