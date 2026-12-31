import { VERSION } from './version.js';
export const HELP = `rp ${VERSION} — CLI & API for River Pilot on Windows, Linux, macOS
Usage: rp [global options] <command> [arguments...]
GLOBAL OPTIONS
  --json            print raw JSON from River Pilot
  --no-color        disable colors
  --exe <path>      path to river-pilot (default: auto-detect)
  --config <path>   rp configuration file (default: <working folder>/.rp/config.json)
  --target <name>   use this target from ~/.config/river-pilot/cli.toml
  -h, --help        help  ·  -v, --version  version
CONVERSATION (Chief of Staff)
  say <message>               send to Chief of Staff and wait for a reply (--no-wait, --timeout N, --thread T, --key K)
  last [-n N]                 last messages from Chief of Staff (alias: chief)
THREADS
  threads                     list threads (--warp W --status S --placement P --unread --needs-human)  (alias: ls)
  show <thread> [-m N]        details + last messages
  new <message|-> [--stdin | @file]  new thread (--title --cwd --model --effort --worktree --branch --host --key --flag --wait)
  send <thread> <message|-> [--stdin | @file]  send a message (--steer --wait --key)
  wait <thread> <request>     wait for a request reply (--timeout N)
  stop <thread>               stop the running turn
  move <thread> [active|backlog|retired] [--warp W]
  rename <thread> <title>
  flag <thread> <flag> [--off]
  transcript <thread> [--before N] [--limit N]
MODELS, REASONING, TOOL CALLS
  models                      list models + allowed effort (reasoning) levels
  model-route                 active model route (provider, endpoint, api, account)
  model <thread> [--model M] [--effort E] [--context-window N]   set model, reasoning effort, context window
  effort <thread> <level>     set reasoning effort only
  approve-request <thread> [--request ID] [--deny]   allow/deny a tool call request
  cancel-tool <thread> --call ID                     cancel a tool call
  kill <thread> [--with-tools]                       stop a thread (+ its tools)
HUMAN DECISIONS (Needs you)
  needs                       items waiting for you
  answer <thread> [--question ID] [--text T] [--choose O ...] [--skip] [--answers JSON]
  approve <thread> [--approval ID] [--deny]
RUNTIME & ACCOUNTS
  status                      runtime summary (daemon + hosts + threads + chief)
  runtime                     daemon status + hosts + models + accounts
  daemon <status|...>         forward to \`river-pilot daemon\`
  hosts                       own hosts + linked hosts
  targets                     configured cli.toml targets
  target <add|remove> ...     manage targets
  search <query>              search transcripts of all threads
  context <thread>            skills & documents loaded by the thread
  history <thread>            transcript message count
  waiting <thread>            queue & pending requests
  board [--events N] [--limit N]   Status Board
  warps                       list warps + thread counts
LOW LEVEL (identical to the harness)
  act <name> k=v k:=json ...   any act the window performs
  workflow <op> [--thread T] k=v ...  workflow operation
  backend <method> k=v ...     any backend method
  call <json|->                raw session call (transcript_page, ...)
  exec [--host H] [--stdin] -- <command...>   run a command on a host
  raw <args...>                forward directly to \`river-pilot cli\`
  skill [--memory]             print the CLI guide skill  ·  setup <dest>  remote install script
UTILITIES
  doctor                      check exe, config, daemon, Chief of Staff, models
  config [show|path|init|set|unset]   manage rp configuration (show: secrets masked; --reveal for full values)
  key [show] [--reveal]       show the gateway API key (source: GATEWAY_API_KEY env or gatewayApiKey config)
  key new [--reveal]          generate a random sk-rp-… key and save it to rp config (shown masked)
  key set <key>               store a key of your choice  ·  key clear  remove the key
  api                         mapping table: harness tool → rp command → API method
  serve [--port 8787] [--host 127.0.0.1] [--key K] [--gen-key] [--no-auth] [--thread T] [--cwd D] [--timeout N]
                              run the OpenAI-compatible gateway (/v1/chat/completions, /v1/completions, /v1/responses, /v1/models,
                              /v1/threads, /v1/usage, /health). Key required (gatewayApiKey config / GATEWAY_API_KEY / --key / --gen-key);
                              --no-auth is only allowed explicitly for loopback; non-loopback --host without a key is rejected.
  usage [--limit N] [--json]  gateway token usage log (.rp/usage.jsonl) + summary per model/user
Exit codes match the River Pilot CLI: 0 done · 1 failed · 2 needs you · 3 still running · 64 usage · 69 unreachable · 70 rejected.
`;
