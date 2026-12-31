# River-Bridge — `rp`

[![Node.js](https://img.shields.io/badge/node-%E2%89%A518.17-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)
[![Version](https://img.shields.io/badge/version-2.4.0-orange)](CHANGELOG.md)
[![OpenAI-compatible](https://img.shields.io/badge/API-OpenAI--compatible-412991)](README.md#4-gateway-openai-compatible)

A professional **Node.js** CLI and API for River Pilot on **Windows, Linux, and macOS**.

- Every River Pilot CLI command exposed by the harness (`river-pilot cli … --json`) is wrapped into a clean `rp` command, plus a JavaScript API whose surface is **identical to the harness tools**.
- Manage per-thread **reasoning / thinking effort**, **tool calls** (approve, cancel, kill), **threads**, **accounts & providers**, and **runtime** (daemon, hosts, targets).
- Includes an **OpenAI-compatible gateway**: `POST /v1/chat/completions`, `POST /v1/responses`, `POST /v1/completions`, `GET /v1/models`, `GET /v1/usage` — with `Authorization: Bearer GATEWAY_API_KEY`, function calling, `context_window`/`max_tokens`, reasoning `low|medium|high|max`, and token logging.
- **All config and state live inside the working folder** (`<project folder>/.rp/`); nothing is written to `%APPDATA%` or `~/.config`.

Zero npm dependencies — only Node.js ≥ 18.17 is required.

---

## 1. Installation

```bash
git clone https://github.com/superanomaly/River-Bridge.git River-Bridge
cd River-Bridge
node scripts/install.mjs                          # adds bin/ to the user PATH
```

- **Windows** — adds the `bin` folder inside the clone (e.g. `C:\path\to\River-Bridge\bin`) to the *User* `PATH` (via `[Environment]::SetEnvironmentVariable`), after which `rp.cmd` can be invoked from any terminal. Close and reopen the terminal.
- **Linux / macOS** — creates a `~/.local/bin/rp` symlink and applies `chmod +x`. Make sure `~/.local/bin` is on `PATH`.

Without installing anything (from the clone folder):

```bash
node bin/rp.js doctor
```

Once installed (the `bin` folder is on `PATH`), just call it from any project folder:

```bash
rp doctor
```

`rp` finds `river-pilot` automatically: `RP_EXE` / `RIVER_PILOT_EXE` → config `exe` → `PATH` → default install locations (Windows `%LOCALAPPDATA%\River Pilot`, Linux `~/.local/bin`, `/usr/local/bin`, `/opt/river-pilot`, …).

---

## 2. Commands

```
rp [--json] [--no-color] [--exe PATH] [--config PATH] [--target NAME] <command> …
```

| Category | Commands |
|---|---|
| Conversation | `say <message>` · `last [-n N]` (alias `chief`) |
| Threads | `threads [--warp W --status S --placement P --unread --needs-human]` · `show <id> [-m N]` · `new <message>` · `send <id> <message> [--steer --wait]` · `wait <id> <request>` · `stop <id>` · `move <id> [active\|backlog\|retired] [--warp W]` · `rename <id> <title>` · `flag <id> <flag> [--off]` · `transcript <id> [--before N]` |
| Models & reasoning | `models` · `model-route` · `model <id> [--model M] [--effort E] [--context-window N]` · `effort <id> <level>` |
| Tool calls | `approve-request <id> [--request R] [--deny]` · `cancel-tool <id> --call C` · `kill <id> [--with-tools]` |
| Needs you | `needs` · `answer <id> [--question Q --text T --choose O … --skip --answers JSON]` · `approve <id> [--approval A] [--deny]` |
| Runtime & accounts | `status` · `runtime` · `daemon <status\|start\|stop\|…>` · `hosts` · `targets` · `target add\|remove` · `search <query>` · `context <id>` · `history <id>` · `waiting <id>` · `board [--events N]` · `warps` |
| Low level | `act <name> k=v k:=json` · `workflow <op> [--thread T] k=v` · `backend <method> k=v` · `call <json\|->` · `exec [--host H] [--stdin] -- <cmd>` · `raw <args…>` · `skill [--memory]` · `setup <dest>` |
| Gateway | `serve [--port 8787] [--host 127.0.0.1] [--key K] [--gen-key] [--thread T] [--cwd D] [--timeout N]` · `usage [--limit N] [--json]` |
| Utilities | `doctor` · `config [show\|path\|init]` · `key [show\|new\|set\|clear]` · `api` · `--help` · `--version` |

Exit codes are identical to `river-pilot cli`: `0` done · `1` failed · `2` thread needs you · `3` still running at timeout · `64` usage · `69` River Pilot unreachable/not found · `70` rejected. With `--json`, `rp` prints raw JSON from River Pilot.

Examples:

```bash
rp doctor
rp threads --status running
rp show e3863cc5 -m 3
rp new "Fix bug X" --title "Bug X" --cwd <project-folder> --model river/deepseek-ai/DeepSeek-V4.1-Flash-1214 --effort high --worktree --wait
rp effort e3863cc5 high
rp model e3863cc5 --model river/moonshotai/Kimi-K3.1-Pro --effort max
rp approve-request e3863cc5 --request req_abc          # allow the tool call
rp approve-request e3863cc5 --deny                     # deny pending requests in that thread (ids come from `rp waiting`)
rp cancel-tool e3863cc5 --call call_123
rp kill e3863cc5 --with-tools
rp needs
rp answer e3863cc5 --question <id> --choose Adopt
rp transcript e3863cc5 --before 2921 --limit 30
rp runtime
rp act set_persistent id=e3863cc5 persistent:='{"tickSecs":3600}'
```

---

## 3. JavaScript API — same surface as the harness

```js
import { open } from './src/index.js';

const { rp, harness } = open();         // rp = client (RiverPilot), harness = harness tool surface

await harness.state();                                  // like the `state` tool
await harness.readThread({ id, view: 'state' });        // view: 'records' | 'state' | 'transcript'
await harness.readThread({ id, view: 'transcript', before });
await harness.threadList({ warp: 'Staff', status: 'running' });
await harness.create('do X', { model, effort, worktree: true, cwd });
await harness.send(id, 'message', { steer: true });
await harness.wait(id, requestId, { timeoutSecs: 600 });
await harness.setModel(id, { model, effort: 'high' });
await harness.approveRequest(id, { request, allow: true });
await harness.cancelTool(id, callId);
await harness.killThread(id, { withTools: true });
await harness.answer(id, { question, text, choose: ['Adopt'] });
await harness.approvePending(id, { approval, deny: false });
await harness.act('set_title', { id, title: 'New' });
await harness.workflow('plans', { limit: 3 }, { thread: id });
await harness.backend('models');
await harness.call({ request: 'transcript_page', threadId: id, before: 2921 });
await harness.exec({ host, command: ['ls', '-la'] });
await harness.board({ limit: 10 });
await harness.models();
```

Every method returns a `Result`:

```js
{ code, signal, stdout, stderr, json, ok, timedOut }
```

`code` is the raw River Pilot CLI exit code, so API usage is identical to the harness — including timeout handling (`3`), needs you (`2`), and unreachable (`69`). Run `rp api` for the full mapping table **harness tool → rp command → API method**.

Client options:

```js
const rp = new RiverPilot({ exe, configFile, target, env });
const res = await rp.cli(['thread', 'list', '--json']);   // raw
```

---

## 4. OpenAI-compatible gateway

### API key (`GATEWAY_API_KEY`) — where does it come from?

You do not need to extract any key from River Pilot: the gateway uses the River Pilot daemon already signed in on this machine (the River account session is stored by River Pilot itself in `%APPDATA%\river-pilot\config.toml`; `rp` **never reads its credentials** — only provider/model names for the `rp runtime` summary, without tokens). `GATEWAY_API_KEY` is **your own chosen secret** between clients and the local gateway. There are four ways to set it (in priority order):

| Source | How |
|---|---|
| flag | `rp serve --key <key>` |
| env | `GATEWAY_API_KEY=<key>` (alias `RP_GATEWAY_API_KEY`, or `RP_CONFIG_GATEWAY_API_KEY`) |
| config | `rp key new` → fills `gatewayApiKey` in `<working folder>\.rp\config.json` |

```bash
rp key new                          # generate a random sk-rp-… key and store it in rp config
rp key                              # show the active key (source + masked 12…4 characters)
rp key show --reveal                # print it in full (only with --reveal)
rp key set <your-key>               # use your own key
rp key clear                        # remove the key from config
rp serve --gen-key                  # generate a key at serve time if none exists
rp config show --reveal             # print config including the key (masked without --reveal)
```

**The key is mandatory.** `rp serve` refuses to run without one and prints instructions for creating it. For local development without auth, use `--no-auth` **explicitly** — only allowed for loopback (`127.0.0.1`/`localhost`/`::1`); binding to a non-loopback host without a key is rejected. Once a key exists, every request must send `Authorization: Bearer <key>`; otherwise it gets `401 invalid_api_key`. On POSIX, `config.json` and state are written with mode `600`.

### Security & access limits

- Cross-origin requests are rejected: POST requires `Content-Type: application/json`, a foreign (or `null`) `Origin` header is rejected, and a non-loopback `Host` is rejected unless allowlisted. CORS headers are only returned to allowed origins (`gatewayAllowedOrigins`, `Vary: Origin`); there is no longer `Access-Control-Allow-Origin: *` for foreign origins.
- `thread_id` / `X-RP-Thread` may only point to threads **recorded by the gateway**; other River Pilot threads (including Chief of Staff) are rejected with `403` unless `gatewayAllowExternalThreads: true`.
- `rp.cwd` is restricted to `gatewayCwd` or the `gatewayAllowedCwds` list; `rp.branch` / `rp.worktree` / `rp.flags` are rejected unless `gatewayAllowOverrides: true`.
- **Rate limit** per key/IP (`gatewayRateLimitPerMin`, default `120`/minute → `429` + `Retry-After`), concurrent request limit (`gatewayMaxConcurrent`, default `64` → `429`), and a `10 MiB` body limit (`413` JSON).
- `/health` does not leak thread names or secrets; only non-secret fields.
- Jobs still running are **not** cancelled when a client disconnects; the River Pilot thread still finishes its reply in the daemon.

```bash
export RP_CONFIG_gatewayModel="river/deepseek-ai/DeepSeek-V4.1-Flash-1214"   # optional
rp serve --port 8787                              # or: rp gateway
```

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $(rp key show --reveal | head -1 | awk '{print $2}')" \
  -H "Content-Type: application/json" \
  --data '{
    "model": "river/deepseek-ai/DeepSeek-V4.1-Flash-1214",
    "messages": [{"role": "user", "content": "Hello!"}]
  }'
```

On PowerShell (Windows):

```powershell
$key = (rp key show --reveal | Select-Object -First 1) -replace '^key\s+', ''
Invoke-RestMethod -Uri http://127.0.0.1:8787/v1/chat/completions -Method Post `
  -Headers @{ Authorization = "Bearer $key" } -ContentType 'application/json' `
  -Body '{"model":"river/deepseek-ai/DeepSeek-V4.1-Flash-1214","messages":[{"role":"user","content":"Hello!"}]}'
```

The response is an OpenAI `chat.completion`:

```json
{
  "id": "chatcmpl-rp-…",
  "object": "chat.completion",
  "created": 1767000000,
  "model": "river/deepseek-ai/DeepSeek-V4.1-Flash-1214",
  "choices": [{"index": 0, "message": {"role": "assistant", "content": "…"}, "finish_reason": "stop"}],
  "usage": {
    "prompt_tokens": 12, "completion_tokens": 34, "total_tokens": 46,
    "prompt_tokens_details": {"cached_tokens": 0},
    "completion_tokens_details": {"reasoning_tokens": 8}, "estimated": true
  },
  "x_river_pilot": {"thread_id": "…", "outcome": "replied", "effort": "high", "context_window": 1000000, "usage_estimated": true}
}
```

Routes: `POST /v1/chat/completions` · `POST /v1/responses` · `POST /v1/completions` · `GET /v1/models` · `GET /v1/models/:id` · `GET /v1/usage` · `GET /v1/threads` · `GET /health`.

### Using it from other harnesses (OpenCode, Cline, Continue, Codex, OpenAI SDK)

The gateway speaks the standard OpenAI protocol, so any harness with an *OpenAI-compatible / custom base URL* setting can use it:

```
Base URL : http://127.0.0.1:8787/v1
API key  : <your GATEWAY_API_KEY>
Model    : river/deepseek-ai/DeepSeek-V4.1-Flash-1214   (or anything from GET /v1/models)
```

- **OpenCode** (`opencode.json`): `"provider": {"rp": {"npm": "@ai-sdk/openai-compatible", "options": {"baseURL": "http://127.0.0.1:8787/v1", "apiKey": "…"}, "models": {"river/deepseek-ai/DeepSeek-V4.1-Flash-1214": {"name": "DeepSeek V4.1 via River", "reasoning": true}, "river/moonshotai/Kimi-K3.1-Pro": {"name": "Kimi K3.1 Pro via River", "reasoning": true}}}}` then select model `rp/river/deepseek-ai/…`. `"reasoning": true` makes OpenCode show the Thinking block and the effort selector.
- **Cline / Roo / Continue / `openai` SDK**: set *Base URL* to `http://127.0.0.1:8787/v1`, *API Key* = `GATEWAY_API_KEY`, *Model* = an id from `/v1/models`.
- **Responses API clients (Codex CLI, etc.)**: point to `http://127.0.0.1:8787/v1` — `POST /v1/responses` is supported (string `input`, `instructions`, `tools`, `reasoning.effort`, `max_output_tokens`, `stream`).
- Streaming: `stream: true` uses standard SSE (`chat.completion.chunk`, `[DONE]`; `stream_options.include_usage` adds a final `usage` chunk; tool calls are sent as `delta.tool_calls`). **`/v1/completions` is now SSE too** (`text: …`). **Reasoning is streamed too**: the gateway polls the River Pilot thread transcript every `gatewayStreamPollMs` (default 250 ms) while the thread works, then sends incremental `delta.reasoning_content` (the "Thinking" block in OpenCode), followed by incremental `delta.content` as the answer grows; non-stream includes `message.reasoning_content`. All SSE responses still send headers immediately + a comment heartbeat every 15 seconds. `/v1/responses` adds `reasoning` items and `response.reasoning_summary_text.delta` / `response.output_text.delta` events.
- Validation: unknown `model` → `404 model_not_found`; unknown `reasoning_effort` → `400` (`param: reasoning_effort`); an `effort` unsupported by the model is mapped to the nearest supported level (e.g. `medium` → `high` on a `low|high|max` model).

> The gateway is not a tool interpreter: **client tools** (e.g. OpenCode tools) are executed by the client after the gateway returns `tool_calls`; **River Pilot's own tools** (shell, read/write files, etc.) are still executed by the thread inside River Pilot.

### Mapping to the River Pilot harness

| OpenAI parameter | What it does |
|---|---|
| `messages` | `system` **and `developer`** → leading instructions; history (`user`/`assistant`/`tool`) → history section; the last `user` message + the tool chain after it go at the end of the prompt. Sent via `thread new` / `thread send` then `thread wait` |
| `model` | thread model; `"rp"`/`"river-pilot"`/empty → `gatewayModel` or `defaultModel`; validated against the model list (`404 model_not_found`) |
| `reasoning_effort` / `reasoning.effort` / `rp.effort` | → thread effort: `none`/`off`/`disabled`/`minimal`/`low`→`low`, `medium`/`med`/`moderate`→`medium`, `high`/`on`/`enabled`→`high`, `xhigh`/`max`→`max`; values outside the model list are mapped to the nearest supported level; unknown values → `400` |
| `thinking` | `false` → `low` · `true` → `high` · `{type:"disabled"}` → `low` · `{type:"enabled", budget_tokens:N}` → `N<2048 low`, `<8192 medium`, `<32768 high`, otherwise `max` · `{enabled:false}` → `low` |
| `reasoning: { enabled: false }` | → `low` (without `reasoning_effort`; `reasoning.enabled`/`budget_tokens` are mapped like `thinking`) |
| (not set) | use `gatewayEffort`, then `defaultEffort` |
| `max_tokens` / `max_completion_tokens` / `max_output_tokens` | output token limit: the model is told in the prompt (`[Output limit]`) and the reply is hard-truncated (±4 characters/token); when truncated → `finish_reason: "length"` + `x_river_pilot.truncated: true` |
| `context_window` / `contextWindow` / `max_context_tokens` | context budget: history is trimmed to fit, and the value is forwarded to the thread's `set_model` (e.g. `200000` or `1000000`; a value rejected by the model → `400` with its original message). **When not set**: use `gatewayContextWindow`, then the per-model default — **DeepSeek and Kimi 1,000,000** (others use River Pilot's default). `GET /v1/models` reports the same `context_window`, and replies include `x_river_pilot.context_window` |
| `tools` / `functions` (Chat) and `tools` (Responses) | function definitions go into the prompt; the model must reply with a **complete JSON** `{"tool_calls":[…]}` (not JSON in the middle of prose, tool names must be registered, `arguments` must be valid); the gateway returns OpenAI `message.tool_calls` + `finish_reason: "tool_calls"` |
| `tool_choice` / `function_call` | `none` → tools are not offered · `required`/`any` → must call one tool: one reminder is sent to the same thread, and if it still does not call one → `422 tool_call_required` · `{name}` → must call that tool · `auto` → free choice |
| `stream: true` | SSE `chat.completion.chunk` + `[DONE]` (Chat) and text SSE `text: …` (Completions); incremental `delta.reasoning_content` from the transcript when available, then `delta.content`; `stream_options.include_usage` → final `usage` chunk; tool calls → `delta.tool_calls`; `: ping` heartbeat every 15 s |
| `user` | conversation key: one thread per `user`, mapped in `.rp/gateway-threads.json` |
| `conversation_id` / `X-Conversation-Id` header | explicit conversation key (the same thread is reused) |
| `X-RP-Thread` header / `thread_id` | send to a specific existing thread |
| `rp: { cwd, worktree, branch, flags, effort, model, thread, timeout, contextWindow, max_tokens, conversation }` | extra harness options for a new thread (`flags` = thread extension flag); `cwd` must be in `gatewayCwd`/`gatewayAllowedCwds`; `branch`/`worktree`/`flags` require `gatewayAllowOverrides` |

### Threads, concurrency, and parallelism

- **Default `gatewayThreadMode: "per-request"`**: every request that does not specify `user`/`conversation_id`/`X-RP-Thread` gets its **own new River Pilot thread** (titled `OpenAI Gateway · <random-id>`), so 5 concurrent requests → 5 different `thread_id`s and 5 different completion `id`s, all running **in parallel** in River Pilot. New threads are moved to `backlog` after replying (`gatewayThreadPlacement`).
- `per-user`: one thread per `user`; `shared`: one shared thread titled `gatewayThread`.
- Requests for the **same conversation** (same `user`, `conversation_id`, or `X-RP-Thread`) are serialized with a per-conversation lock; different conversations do not wait for each other.
- Old threads that have been deleted are replaced automatically when reached through the `user`/`conversation_id` map.
- **Models & multi-account/provider**: the model list is fetched live from River Pilot (`harness.models()`), so every account/sign-in and provider configured in River Pilot is listed (`provider`, `owned_by`, `efforts`, `context_window`). Model ids (`provider/model`) are passed through to River Pilot as-is so the right account is selected by River Pilot; switching model/effort across providers on the same thread uses `act set_model` together with `contextWindow` (so the 1M value is not cleared). Aliases `rp`/`river-pilot`/`openai-gateway` use River Pilot's active default model (`model_route`).

### Token accounting

- Every request writes one JSON line to `.rp/usage.jsonl`: `at, request_id, kind, model, effort, thread_id, user, conversation_id, outcome, stream, finish_reason, prompt_tokens, completion_tokens, total_tokens, cached_tokens, reasoning_tokens, estimated, duration_ms, tools, max_tokens, context_window`.
- `GET /v1/usage` (requires Bearer) and `rp usage` summarize: totals per `model`, per `user`, per `outcome`, plus reasoning tokens (from the thread transcript's `reasoning` items).
- Token numbers are **estimates** (±4 characters/token) and `cached_tokens` is always `0` because River Pilot does not report token/cache usage; `estimated: true` marks that. Set `usageLog: false` to disable logging.

### Timeouts and Needs you

- If a thread exceeds the timeout, the gateway returns an OpenAI-style `504` with `code: "gateway_timeout"` (no longer `finish_reason: "length"`), `x_river_pilot.outcome: "timeout"`, and the thread is marked **busy** until the timeout expires; other requests to that thread are rejected with `409` until it finishes. Call again with the same `X-RP-Thread` to fetch the result later.
- If a thread stops to ask for **tool call permission** or an **answer** (Needs you, exit code 2), the gateway does not error: the reply contains `x_river_pilot.outcome: "needs_you"` plus `question`/`approval`, and `content` explains what is being asked. Resolve with `rp approve <thread> --approval <id>` or `rp answer <thread> …`, then send again with the same thread.

### Known limitations

- **Tokens = estimates** (±4 characters/token, `estimated: true`); `cached_tokens` is always 0; there is no official River Pilot tokenizer. `max_tokens` truncates text after the thread finishes (cost/model is not stopped), marked `truncated: true`.
- **Incremental streaming (not token-by-token)**: the gateway polls the River Pilot transcript every `gatewayStreamPollMs` (default 250 ms) while the thread works, so `reasoning_content` and `content` arrive incrementally per poll (usually every ~250 ms), not per token. Content that could still be tool-call JSON (starting with `{` or a ```json block) is held until it is clearly not a tool call, and `tool_choice: required` holds content until `tool_calls` is final (reasoning still streams). With `max_tokens`, content streaming stops at a safe boundary (60% of the budget) and the rest is sent after final truncation. `gatewayStreamPollMs: 0` disables polling (everything is sent at the end).
- **Text-shaped prompts**: `system`/`developer` are merged, history is rendered, tools become instructions; the gateway cannot prevent prompt injection. Every `per-request` request creates a real River Pilot thread (no automatic cleanup). `needs_you` stays pending until resolved manually.
- **Upstream errors** are mapped to `502 upstream_error` with a generic message + `x_river_pilot.ref` (River Pilot stderr only goes to internal logs, looked up via the same `ref`).

OpenAI SDK example (optional, requires the `openai` package):

```js
import OpenAI from 'openai';
const client = new OpenAI({ baseURL: 'http://127.0.0.1:8787/v1', apiKey: process.env.GATEWAY_API_KEY });
const out = await client.chat.completions.create({
  model: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214',
  messages: [{ role: 'user', content: 'Hello!' }],
  reasoning_effort: 'high',
});
console.log(out.choices[0].message.content);
```

---

## 5. Configuration

Files: **inside the working folder** — `<working folder>/.rp/config.json` (the `.rp/` folder is created automatically and is `.gitignore`d). Nothing is written to `%APPDATA%`, `~/.config`, or any other folder outside the project. Contents:

| File in `.rp/` | Contents |
|---|---|
| `config.json` | `rp` / gateway configuration |
| `gateway-threads.json` | gateway conversation → River Pilot thread map |
| `usage.jsonl` | token usage log for every gateway request |

Can only be relocated if you ask for it: `RP_CONFIG=<path>` or `RP_STATE_DIR=<folder>` (e.g. for tests).

`rp config init`, `rp config show`, `rp config path`.

| Key | Default | Meaning |
|---|---|---|
| `exe` | `""` | path to `river-pilot`; empty = auto-detect |
| `timeoutSecs` | `600` | wait limit for `say` / `wait` |
| `color` | `"auto"` | `auto` \| `always` \| `never` |
| `lastMessages` | `3` | number of messages for `rp last` |
| `eventCount` | `8` | number of activity events for `rp board` |
| `defaultModel` | `""` | default model for `rp new` / gateway |
| `defaultEffort` | `""` | default effort for `rp new` / gateway |
| `gatewayPort` / `gatewayHost` | `8787` / `127.0.0.1` | `rp serve` address |
| `gatewayThread` | `"OpenAI Gateway"` | base title for gateway threads |
| `gatewayThreadMode` | `"per-request"` | `per-request` \| `per-user` \| `shared` |
| `gatewayThreadPlacement` | `"backlog"` | placement of new threads after replying (`""` = leave as-is) |
| `gatewayCwd` / `gatewayWorktree` / `gatewayFlags` | `""` / `false` / `[]` | gateway thread options |
| `gatewayModel` | `""` | default gateway model |
| `gatewayEffort` | `""` | default gateway reasoning effort (`low`/`medium`/`high`/`max`) |
| `gatewayContextWindow` | `0` | default context window for gateway threads; `0` = per-model default (**DeepSeek & Kimi: 1,000,000 tokens**, others use River Pilot's default) |
| `gatewayMaxTokens` | `0` | default gateway output token limit (0 = unlimited) |
| `gatewayTimeoutSecs` | `300` | gateway reply wait limit |
| `gatewayApiKey` | `""` | gateway Bearer key (filled by `rp key new`; empty = `rp serve` refuses to run unless `--no-auth`) |
| `gatewayAllowedOrigins` / `gatewayAllowedHosts` | `[]` | additional allowed origins/hosts (besides loopback) |
| `gatewayAllowedCwds` | `[]` | working folder allowlist for `rp.cwd` (besides `gatewayCwd`) |
| `gatewayAllowOverrides` | `false` | allow clients to set `rp.branch`/`rp.worktree`/`rp.flags` |
| `gatewayAllowExternalThreads` | `false` | allow `thread_id` to point to threads outside the gateway map |
| `gatewayRateLimitPerMin` | `120` | requests per minute per key/IP (`0` = unlimited) |
| `gatewayMaxConcurrent` / `gatewayStreamPollMs` | `64` / `250` | concurrent gateway request limit; transcript poll interval (ms) for reasoning/content streaming (`0` = no live polling, reasoning + text sent at the end) |
| `usageLog` | `true` | log tokens for every request to `.rp/usage.jsonl` (rotated to `.1` after exceeding 10 MiB) |

All keys can be overridden via env: `RP_CONFIG_<UPPER_SNAKE_KEY>` (e.g. `RP_CONFIG_GATEWAY_MODEL`), `RP_EXE`, `RP_CONFIG`, `RP_STATE_DIR`, `RP_TARGET`, `GATEWAY_API_KEY`.

Display: on legacy Windows consoles (without UTF-8) glyphs are automatically replaced with ASCII (`* o ~ x`, `-`, `...`); in Windows Terminal/VS Code/Linux/macOS they remain Unicode. Force with `RP_ASCII=1` or `RP_ASCII=0`.

---

## 6. Structure & testing

```
bin/rp.js              thin CLI: parse arguments → command registry → exit code
src/cli/args.js        parse CLI options/flags/fields (stops at --)
src/cli/context.js     command context: client, harness, ink, out/err, show()
src/cli/io.js          stdin/files (@file), stringify, colors
src/cli/help.js        help text  ·  src/cli/version.js  version from package.json
src/cli/registry.js    command name → handler map
src/cli/commands/*.js  per-domain handlers: conversation, threads, models, needs, board,
                       runtime, lowlevel, gateway, utility
src/cli/doctor.js      `rp doctor` checks
src/client.js          RiverPilot — wrapper around `river-pilot … --json`
src/harness.js         Harness — same API surface as the harness tools (+ HARNESS_MAP)
src/config.js          rp config schema + validation + read/write
src/paths.js           working folder & state (.rp) locations
src/exe.js             River Pilot executable lookup
src/river-config.js    summary of River Pilot config.toml (without credentials)
src/errors.js          exit codes & error classes
src/format.js          pure formatting (time, duration, column widths, act fields)
src/views.js           table/color rendering
src/proc.js            child process execution (timeout, stdin, output limit)
src/factory.js         createClient()  ·  src/index.js  public exports
src/gateway.js         public gateway barrel (stable import contract)
src/gateway/effort.js      reasoning levels, aliases, thinking → effort
src/gateway/prompt.js      prompt, tools, tool-call parsing
src/gateway/tokens.js      token estimation, truncation, trimming, usage
src/gateway/thread-map.js  conversation → thread map (atomic, validated, pruned)
src/gateway/usage-log.js   usage log (.rp/usage.jsonl) + rotation
src/gateway/storage.js     atomic JSON write
src/gateway/http.js        JSON/SSE helpers, HTTP errors, body limit
src/gateway/security.js    Host/Origin/Bearer/client checks
src/gateway/rate-limit.js  sliding-window rate limit
src/gateway/locks.js       per-thread locks (deadlock-free)
src/gateway/settings.js    gateway configuration snapshot
src/gateway/routing.js     model & effort, model list
src/gateway/model-defaults.js default context window per model family (DeepSeek/Kimi 1M)
src/gateway/threads.js     create threads, thread settings, thread/cwd/override permissions
src/gateway/conversation.js conversation, per-thread queue, timeout/busy
src/gateway/stream-poller.js poll River Pilot transcript while the thread works → reasoning/content deltas
src/gateway/delta-stream.js hold/release content choices (so tool-call JSON does not leak as content)
src/gateway/completion.js   body validation, required tools, truncation, usage
src/gateway/payloads.js     Chat/Completions/Responses response formats (non-stream)
src/gateway/sse.js          Chat/Completions/Responses SSE sessions + final delta reconciliation
src/gateway/usage-record.js per-request usage recording
src/gateway/routes.js      security middleware + HTTP router
src/gateway/server.js      composition root (wires up the gateway modules)
scripts/install.mjs    PATH installer (Windows / Linux / macOS)
scripts/lint.mjs       lint: syntax, no comments, style, module boundaries, circular imports
scripts/format.mjs     formatter: LF, no trailing whitespace, at most one blank line
scripts/lib/js-comments.mjs  string/template/regex comment scanner
Dependency direction: CLI → gateway → domain (gateway does not import CLI/harness; harness is injected)
tests/                 node:test — rp + gateway + hardening + cli + streaming
docs/                  audit-2026-12-31.md — full audit results & remediation plan
.rp/                   config.json, gateway-threads.json, usage.jsonl (local state, gitignored)
```

```bash
npm test          # node --test tests/rp.test.js tests/gateway.test.js tests/hardening.test.js tests/cli.test.js tests/streaming.test.js
npm run lint      # syntax + no comments + style + module boundaries + no circular imports
npm run format    # format style (npm run format:check to only check)
npm run doctor    # check exe, config, daemon, Chief of Staff, models
```

The source code contains no comments; behavior documentation lives in this README, `rp --help`, and `docs/`.

---

## 7. License

[MIT](LICENSE) © Superdev
