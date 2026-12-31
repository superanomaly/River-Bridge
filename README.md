# River-Bridge — `rp`

[![Node.js](https://img.shields.io/badge/node-%E2%89%A518.17-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)
[![Version](https://img.shields.io/badge/version-2.4.0-orange)](CHANGELOG.md)
[![OpenAI-compatible](https://img.shields.io/badge/API-OpenAI--compatible-412991)](README.md#4-gateway-openai-compatible)

CLI dan API **Node.js** profesional untuk River Pilot di **Windows, Linux, dan macOS**.

- Semua perintah CLI River Pilot yang ada di harness (`river-pilot cli … --json`) dibungkus jadi perintah `rp` yang rapi, plus API JavaScript yang permukaannya **sama persis dengan tool harness**.
- Bisa mengatur **reasoning / thinking effort** per thread, **tool call** (approve, cancel, kill), **thread**, **akun & provider**, dan **runtime** (daemon, host, target).
- Termasuk **gateway OpenAI-compatible**: `POST /v1/chat/completions`, `POST /v1/responses`, `POST /v1/completions`, `GET /v1/models`, `GET /v1/usage` — dengan `Authorization: Bearer GATEWAY_API_KEY`, function calling, `context_window`/`max_tokens`, reasoning `low|medium|high|max`, dan pencatatan token.
- **Semua config dan state berada di dalam folder kerja** (`<folder proyek>/.rp/`), tidak menulis apa pun ke `%APPDATA%` atau `~/.config`.

Tanpa dependensi npm — cukup Node.js ≥ 18.17.

---

## 1. Pemasangan

```bash
git clone https://github.com/superanomaly/River-Bridge.git River-Bridge
cd River-Bridge
node scripts/install.mjs                          # menambah bin/ ke PATH pengguna
```

- **Windows** — menambahkan folder `bin` di dalam hasil clone (mis. `C:\path\ke\River-Bridge\bin`) ke PATH *User* (lewat `[Environment]::SetEnvironmentVariable`), lalu `rp.cmd` bisa dipanggil dari terminal mana pun. Tutup dan buka lagi terminal.
- **Linux / macOS** — membuat symlink `~/.local/bin/rp` dan memberi `chmod +x`. Pastikan `~/.local/bin` ada di `PATH`.

Tanpa memasang apa pun (dari folder clone):

```bash
node bin/rp.js doctor
```

Setelah terpasang (folder `bin` sudah ada di `PATH`), cukup panggil dari folder proyek mana pun:

```bash
rp doctor
```

`rp` menemukan `river-pilot` secara otomatis: `RP_EXE` / `RIVER_PILOT_EXE` → config `exe` → `PATH` → lokasi pemasangan bawaan (Windows `%LOCALAPPDATA%\River Pilot`, Linux `~/.local/bin`, `/usr/local/bin`, `/opt/river-pilot`, …).

---

## 2. Perintah

```
rp [--json] [--no-color] [--exe PATH] [--config PATH] [--target NAMA] <perintah> …
```

| Kategori | Perintah |
|---|---|
| Percakapan | `say <pesan>` · `last [-n N]` (alias `chief`) |
| Thread | `threads [--warp W --status S --placement P --unread --needs-human]` · `show <id> [-m N]` · `new <pesan>` · `send <id> <pesan> [--steer --wait]` · `wait <id> <request>` · `stop <id>` · `move <id> [active\|backlog\|retired] [--warp W]` · `rename <id> <judul>` · `flag <id> <flag> [--off]` · `transcript <id> [--before N]` |
| Model & reasoning | `models` · `model-route` · `model <id> [--model M] [--effort E] [--context-window N]` · `effort <id> <level>` |
| Tool call | `approve-request <id> [--request R] [--deny]` · `cancel-tool <id> --call C` · `kill <id> [--with-tools]` |
| Needs you | `needs` · `answer <id> [--question Q --text T --choose O … --skip --answers JSON]` · `approve <id> [--approval A] [--deny]` |
| Runtime & akun | `status` · `runtime` · `daemon <status\|start\|stop\|…>` · `hosts` · `targets` · `target add\|remove` · `search <kata>` · `context <id>` · `history <id>` · `waiting <id>` · `board [--events N]` · `warps` |
| Low level | `act <nama> k=v k:=json` · `workflow <op> [--thread T] k=v` · `backend <metode> k=v` · `call <json\|->` · `exec [--host H] [--stdin] -- <cmd>` · `raw <args…>` · `skill [--memory]` · `setup <dest>` |
| Gateway | `serve [--port 8787] [--host 127.0.0.1] [--key K] [--gen-key] [--thread T] [--cwd D] [--timeout N]` · `usage [--limit N] [--json]` |
| Utilitas | `doctor` · `config [show\|path\|init]` · `key [show\|new\|set\|clear]` · `api` · `--help` · `--version` |

Kode keluar sama persis dengan `river-pilot cli`: `0` selesai · `1` gagal · `2` thread butuh Anda · `3` masih jalan saat timeout · `64` pemakaian · `69` River Pilot tak terjangkau/tidak ditemukan · `70` ditolak. Dengan `--json`, `rp` mencetak JSON mentah dari River Pilot.

Contoh:

```bash
rp doctor
rp threads --status running
rp show e3863cc5 -m 3
rp new "Perbaiki bug X" --title "Bug X" --cwd <folder-proyek> --model river/deepseek-ai/DeepSeek-V4.1-Flash-1214 --effort high --worktree --wait
rp effort e3863cc5 high
rp model e3863cc5 --model river/moonshotai/Kimi-K3.1-Pro --effort max
rp approve-request e3863cc5 --request req_abc          # izinkan tool call
rp approve-request e3863cc5 --deny                     # tolak permintaan tertunda di thread itu (id diambil dari `rp waiting`)
rp cancel-tool e3863cc5 --call call_123
rp kill e3863cc5 --with-tools
rp needs
rp answer e3863cc5 --question <id> --choose Adopt
rp transcript e3863cc5 --before 2921 --limit 30
rp runtime
rp act set_persistent id=e3863cc5 persistent:='{"tickSecs":3600}'
```

---

## 3. API JavaScript — permukaan sama dengan harness

```js
import { open } from './src/index.js';

const { rp, harness } = open();         // rp = klien (RiverPilot), harness = permukaan tool harness

await harness.state();                                  // seperti tool `state`
await harness.readThread({ id, view: 'state' });        // view: 'records' | 'state' | 'transcript'
await harness.readThread({ id, view: 'transcript', before });
await harness.threadList({ warp: 'Staff', status: 'running' });
await harness.create('kerjakan X', { model, effort, worktree: true, cwd });
await harness.send(id, 'pesan', { steer: true });
await harness.wait(id, requestId, { timeoutSecs: 600 });
await harness.setModel(id, { model, effort: 'high' });
await harness.approveRequest(id, { request, allow: true });
await harness.cancelTool(id, callId);
await harness.killThread(id, { withTools: true });
await harness.answer(id, { question, text, choose: ['Adopt'] });
await harness.approvePending(id, { approval, deny: false });
await harness.act('set_title', { id, title: 'Baru' });
await harness.workflow('plans', { limit: 3 }, { thread: id });
await harness.backend('models');
await harness.call({ request: 'transcript_page', threadId: id, before: 2921 });
await harness.exec({ host, command: ['ls', '-la'] });
await harness.board({ limit: 10 });
await harness.models();
```

Setiap metode mengembalikan `Result`:

```js
{ code, signal, stdout, stderr, json, ok, timedOut }
```

`code` adalah kode keluar CLI River Pilot apa adanya, jadi pemakaian API identik dengan harness — termasuk penanganan timeout (`3`), butuh Anda (`2`), dan tak terjangkau (`69`). Jalankan `rp api` untuk tabel padanan lengkap **tool harness → perintah rp → metode API**.

Opsi klien:

```js
const rp = new RiverPilot({ exe, configFile, target, env });
const res = await rp.cli(['thread', 'list', '--json']);   // mentah
```

---

## 4. Gateway OpenAI-compatible

### Kunci API (`GATEWAY_API_KEY`) — dari mana?

Tidak ada kunci dari River Pilot yang perlu Anda ambil: gateway memakai daemon River Pilot yang sudah login di mesin ini (sesi akun River disimpan River Pilot sendiri di `%APPDATA%\river-pilot\config.toml`; `rp` **tidak pernah membaca kredensialnya** — hanya nama provider/model untuk ringkasan `rp runtime`, tanpa token). `GATEWAY_API_KEY` adalah **rahasia pilihan Anda sendiri** antara klien dan gateway lokal. Ada empat cara memasangnya (urutan prioritas):

| Sumber | Cara |
|---|---|
| flag | `rp serve --key <kunci>` |
| env | `GATEWAY_API_KEY=<kunci>` (alias `RP_GATEWAY_API_KEY`, atau `RP_CONFIG_GATEWAY_API_KEY`) |
| config | `rp key new` → mengisi `gatewayApiKey` di `<folder kerja>\.rp\config.json` |

```bash
rp key new                          # buat kunci acak sk-rp-… dan simpan ke config rp
rp key                              # lihat kunci aktif (sumber + 12…4 karakter tersamar)
rp key show --reveal                # tampilkan lengkap (hanya dengan --reveal)
rp key set <kunci-pilihan-anda>     # pakai kunci sendiri
rp key clear                        # hapus kunci dari config
rp serve --gen-key                  # buat kunci saat serve jika belum ada
rp config show --reveal             # tampilkan config termasuk kunci (tanpa --reveal disamarkan)
```

**Kunci wajib.** `rp serve` menolak berjalan tanpa kunci dan memberi petunjuk cara membuatnya. Untuk pengembangan lokal tanpa auth, pakai `--no-auth` **secara eksplisit** — hanya boleh untuk loopback (`127.0.0.1`/`localhost`/`::1`); bind ke host non-loopback tanpa kunci ditolak. Begitu kunci ada, setiap request wajib `Authorization: Bearer <kunci>`; tanpa itu dijawab `401 invalid_api_key`. Di POSIX, `config.json` dan state ditulis dengan mode `600`.

### Keamanan & batasan akses

- Request lintas-origin ditolak: POST wajib `Content-Type: application/json`, header `Origin` asing (atau `null`) ditolak, `Host` non-loopback ditolak kecuali terdaftar. Header CORS hanya diberikan ke origin yang diizinkan (`gatewayAllowedOrigins`, `Vary: Origin`), tidak ada lagi `Access-Control-Allow-Origin: *` untuk origin asing.
- `thread_id` / `X-RP-Thread` hanya boleh menunjuk thread yang **dicatat gateway**; thread River Pilot lain (termasuk Chief of Staff) ditolak dengan `403` kecuali `gatewayAllowExternalThreads: true`.
- `rp.cwd` dibatasi ke `gatewayCwd` atau daftar `gatewayAllowedCwds`; `rp.branch` / `rp.worktree` / `rp.flags` ditolak kecuali `gatewayAllowOverrides: true`.
- `Rate limit` per kunci/IP (`gatewayRateLimitPerMin`, bawaan `120`/menit → `429` + `Retry-After`), batas permintaan bersamaan (`gatewayMaxConcurrent`, bawaan `64` → `429`), dan batas body `10 MiB` (`413` JSON).
- `/health` tidak membocorkan nama thread atau rahasia; field non-rahasia saja.
- Job yang masih berjalan **tidak** dibatalkan saat klien memutus koneksi; thread River Pilot tetap menyelesaikan balasannya di daemon.

```bash
export RP_CONFIG_gatewayModel="river/deepseek-ai/DeepSeek-V4.1-Flash-1214"   # opsional
rp serve --port 8787                              # atau: rp gateway
```

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $(rp key show --reveal | head -1 | awk '{print $2}')" \
  -H "Content-Type: application/json" \
  --data '{
    "model": "river/deepseek-ai/DeepSeek-V4.1-Flash-1214",
    "messages": [{"role": "user", "content": "Halo!"}]
  }'
```

Di PowerShell (Windows):

```powershell
$key = (rp key show --reveal | Select-Object -First 1) -replace '^kunci\s+', ''
Invoke-RestMethod -Uri http://127.0.0.1:8787/v1/chat/completions -Method Post `
  -Headers @{ Authorization = "Bearer $key" } -ContentType 'application/json' `
  -Body '{"model":"river/deepseek-ai/DeepSeek-V4.1-Flash-1214","messages":[{"role":"user","content":"Halo!"}]}'
```

Jawaban berbentuk `chat.completion` OpenAI:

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

Rute: `POST /v1/chat/completions` · `POST /v1/responses` · `POST /v1/completions` · `GET /v1/models` · `GET /v1/models/:id` · `GET /v1/usage` · `GET /v1/threads` · `GET /health`.

### Dipakai harness lain (OpenCode, Cline, Continue, Codex, SDK OpenAI)

Gateway bicara protokol OpenAI standar, jadi harness apa pun yang punya pengaturan *OpenAI-compatible / custom base URL* bisa memakainya:

```
Base URL : http://127.0.0.1:8787/v1
API key  : <GATEWAY_API_KEY Anda>
Model    : river/deepseek-ai/DeepSeek-V4.1-Flash-1214   (atau apa pun dari GET /v1/models)
```

- **OpenCode** (`opencode.json`): `"provider": {"rp": {"npm": "@ai-sdk/openai-compatible", "options": {"baseURL": "http://127.0.0.1:8787/v1", "apiKey": "…"}, "models": {"river/deepseek-ai/DeepSeek-V4.1-Flash-1214": {"name": "DeepSeek V4.1 via River", "reasoning": true}, "river/moonshotai/Kimi-K3.1-Pro": {"name": "Kimi K3.1 Pro via River", "reasoning": true}}}}` lalu pilih model `rp/river/deepseek-ai/…`. `"reasoning": true` membuat OpenCode menampilkan blok Thinking dan pemilih effort.
- **Cline / Roo / Continue / SDK `openai`**: isi *Base URL* `http://127.0.0.1:8787/v1`, *API Key* = `GATEWAY_API_KEY`, *Model* = id dari `/v1/models`.
- **Klien Responses API (Codex CLI, dsb.)**: arahkan ke `http://127.0.0.1:8787/v1` — `POST /v1/responses` didukung (string `input`, `instructions`, `tools`, `reasoning.effort`, `max_output_tokens`, `stream`).
- Streaming: `stream: true` memakai SSE resmi (`chat.completion.chunk`, `[DONE]`; `stream_options.include_usage` menambah chunk `usage`; tool call dikirim sebagai `delta.tool_calls`). **`/v1/completions` kini juga SSE** (`text: …`). **Reasoning ikut di-stream**: gateway mem-poll transkrip thread River Pilot tiap `gatewayStreamPollMs` (bawaan 250 ms) selama thread bekerja, lalu mengirim `delta.reasoning_content` bertahap (blok "Pemikiran" di OpenCode), diikuti `delta.content` bertahap saat jawaban tumbuh; non-stream memuat `message.reasoning_content`. Semua SSE tetap mengirim header segera + heartbeat komentar tiap 15 detik. `/v1/responses` menambahkan item `reasoning` dan event `response.reasoning_summary_text.delta` / `response.output_text.delta`.
- Validasi: `model` tak dikenal → `404 model_not_found`; `reasoning_effort` tak dikenal → `400` (`param: reasoning_effort`); `effort` yang tidak didukung model dipetakan ke level terdekat (mis. `medium` → `high` pada model `low|high|max`).

> Gateway bukan penerjemah tool: **tool milik klien** (mis. tool OpenCode) dieksekusi klien setelah gateway mengembalikan `tool_calls`; **tool milik River Pilot** (shell, baca/tulis berkas, dsb.) tetap dijalankan thread oleh River Pilot sendiri.

### Pemetaan ke harness River Pilot

| Parameter OpenAI | Yang dilakukan |
|---|---|
| `messages` | `system` **dan `developer`** → instruksi depan; riwayat (`user`/`assistant`/`tool`) → bagian riwayat; pesan `user` terakhir + rantai tool sesudahnya di akhir prompt. Dikirim via `thread new` / `thread send` lalu `thread wait` |
| `model` | model thread; `"rp"`/`"river-pilot"`/kosong → `gatewayModel` atau `defaultModel`; divalidasi terhadap daftar model (`404 model_not_found`) |
| `reasoning_effort` / `reasoning.effort` / `rp.effort` | → effort thread: `none`/`off`/`disabled`/`minimal`/`low`→`low`, `medium`/`med`/`moderate`→`medium`, `high`/`on`/`enabled`→`high`, `xhigh`/`max`→`max`; nilai di luar daftar model dipetakan ke level terdekat yang didukung; nilai tak dikenal → `400` |
| `thinking` | `false` → `low` · `true` → `high` · `{type:"disabled"}` → `low` · `{type:"enabled", budget_tokens:N}` → `N<2048 low`, `<8192 medium`, `<32768 high`, selain itu `max` · `{enabled:false}` → `low` |
| `reasoning: { enabled: false }` | → `low` (tanpa `reasoning_effort`, `reasoning.enabled`/`budget_tokens` dipetakan seperti `thinking`) |
| (tidak diisi) | pakai `gatewayEffort`, lalu `defaultEffort` |
| `max_tokens` / `max_completion_tokens` / `max_output_tokens` | batas token keluaran: model diberi tahu di prompt (`[Batas keluaran]`) dan balasan dipotong keras (±4 karakter/token); kena potong → `finish_reason: "length"` + `x_river_pilot.truncated: true` |
| `context_window` / `contextWindow` / `max_context_tokens` | anggaran konteks: riwayat dipangkas agar muat, dan nilai diteruskan ke `set_model` thread (mis. `200000` atau `1000000`; nilai yang ditolak model → `400` dengan pesan aslinya). **Bila tidak diisi**: pakai `gatewayContextWindow`, lalu default per model — **DeepSeek dan Kimi 1.000.000** (lainnya bawaan River Pilot). `GET /v1/models` melaporkan `context_window` yang sama dan balasan memuat `x_river_pilot.context_window` |
| `tools` / `functions` (Chat) dan `tools` (Responses) | definisi fungsi masuk prompt; model harus membalas **JSON penuh** `{"tool_calls":[…]}` (bukan JSON di tengah prosa, nama alat harus terdaftar, `arguments` valid); gateway mengembalikan `message.tool_calls` OpenAI + `finish_reason: "tool_calls"` |
| `tool_choice` / `function_call` | `none` → tools tidak ditawarkan · `required`/`any` → wajib panggil satu alat: satu pengingat dikirim ke thread yang sama, bila tetap tidak memanggil → `422 tool_call_required` · `{name}` → wajib alat itu · `auto` → bebas |
| `stream: true` | SSE `chat.completion.chunk` + `[DONE]` (Chat) dan SSE teks `text: …` (Completions); `delta.reasoning_content` bertahap dari transkrip bila ada, lalu `delta.content`; `stream_options.include_usage` → chunk `usage` terakhir; tool call → `delta.tool_calls`; heartbeat `: ping` tiap 15 dtk |
| `user` | kunci percakapan: satu thread per `user`, dipetakan di `.rp/gateway-threads.json` |
| `conversation_id` / header `X-Conversation-Id` | kunci percakapan eksplisit (thread yang sama dipakai ulang) |
| `X-RP-Thread` header / `thread_id` | kirim ke thread tertentu yang sudah ada |
| `rp: { cwd, worktree, branch, flags, effort, model, thread, timeout, contextWindow, max_tokens, conversation }` | opsi tambahan harness untuk thread baru (`flags` = flag ekstensi thread); `cwd` harus di `gatewayCwd`/`gatewayAllowedCwds`, `branch`/`worktree`/`flags` butuh `gatewayAllowOverrides` |

### Thread, konkurensi, dan paralelisme

- **Bawaan `gatewayThreadMode: "per-request"`**: setiap permintaan yang tidak menyebut `user`/`conversation_id`/`X-RP-Thread` mendapat **thread River Pilot baru sendiri** (judul `OpenAI Gateway · <id-acak>`), jadi 5 permintaan bersamaan → 5 `thread_id` berbeda dan 5 `id` completion berbeda, semuanya dijalankan **paralel** di River Pilot. Thread baru dipindahkan ke `backlog` setelah membalas (`gatewayThreadPlacement`).
- `per-user`: satu thread per `user`; `shared`: satu thread bersama berjudul `gatewayThread`.
- Permintaan untuk **percakapan yang sama** (`user`, `conversation_id`, atau `X-RP-Thread` yang sama) diserialkan dengan kunci per percakapan; percakapan berbeda tidak saling menunggu.
- Thread lama yang sudah dihapus diganti otomatis bila datang lewat peta `user`/`conversation_id`.
- **Model & multi akun/provider**: daftar model diambil hidup dari River Pilot (`harness.models()`), jadi semua akun/sign-in dan provider yang terpasang di River Pilot ikut terdaftar (`provider`, `owned_by`, `efforts`, `context_window`). Id model (`provider/model`) diteruskan apa adanya ke River Pilot sehingga akun yang tepat dipilih oleh River Pilot; pindah model/effort antar provider pada thread yang sama memakai `act set_model` sekaligus dengan `contextWindow` (agar nilai 1M tidak terhapus). Alias `rp`/`river-pilot`/`openai-gateway` memakai model default aktif River Pilot (`model_route`).

### Pencatatan token

- Setiap permintaan menulis satu baris JSON ke `.rp/usage.jsonl`: `at, request_id, kind, model, effort, thread_id, user, conversation_id, outcome, stream, finish_reason, prompt_tokens, completion_tokens, total_tokens, cached_tokens, reasoning_tokens, estimated, duration_ms, tools, max_tokens, context_window`.
- `GET /v1/usage` (perlu Bearer) dan `rp usage` merekap: total per `model`, per `user`, per `outcome`, plus token reasoning (dari item `reasoning` transkrip thread).
- Angka token adalah **perkiraan** (±4 karakter/token) dan `cached_tokens` selalu `0` karena River Pilot tidak melaporkan pemakaian token/cache; `estimated: true` menandai itu. Set `usageLog: false` untuk mematikan pencatatan.

### Timeout dan Needs you

- Bila thread melewati timeout, gateway menjawab `504` bergaya OpenAI dengan `code: "gateway_timeout"` (bukan lagi `finish_reason: "length"`), `x_river_pilot.outcome: "timeout"`, dan thread ditandai **sibuk** sampai batas timeout; permintaan lain ke thread itu ditolak `409` sampai selesai. Panggil lagi dengan `X-RP-Thread` yang sama untuk mengambil hasilnya nanti.
- Bila thread berhenti untuk minta **izin tool call** atau **jawaban** (Needs you, kode keluar 2), gateway tidak error: jawaban berisi `x_river_pilot.outcome: "needs_you"` plus `question`/`approval`, dan `content` menjelaskan yang ditanyakan. Selesaikan dengan `rp approve <thread> --approval <id>` atau `rp answer <thread> …`, lalu kirim ulang dengan thread yang sama.

### Keterbatasan yang diketahui

- **Token = estimasi** (±4 karakter/token, `estimated: true`); `cached_tokens` selalu 0; tidak ada tokenizer resmi River Pilot. `max_tokens` memotong teks setelah thread selesai (biaya/model tidak dihentikan), ditandai `truncated: true`.
- **Streaming bertahap (bukan token-per-token)**: gateway mem-poll transkrip River Pilot tiap `gatewayStreamPollMs` (bawaan 250 ms) selama thread bekerja, jadi `reasoning_content` dan `content` tiba bertahap per poll (biasanya tiap ~250 ms), bukan per token. Konten yang masih mungkin berupa JSON tool-call (diawali `{` atau blok ```json) ditahan sampai jelas bukan tool call, dan `tool_choice: required` menahan konten sampai `tool_calls` final (reasoning tetap di-stream). Dengan `max_tokens`, stream konten langsung berhenti di batas aman (60% anggaran) lalu sisanya dikirim setelah pemotongan final. `gatewayStreamPollMs: 0` mematikan poll (semua dikirim di akhir).
- **Prompt berbentuk teks**: `system`/`developer` digabung, riwayat dirender, tools sebagai instruksi; prompt injection tidak bisa dicegah gateway. Setiap permintaan `per-request` membuat thread River Pilot nyata (tidak ada pembersihan otomatis). `needs_you` menggantung sampai diputuskan manual.
- **Error upstream** dipetakan ke `502 upstream_error` dengan pesan generik + `x_river_pilot.ref` (stderr River Pilot hanya ke log internal, dicari lewat `ref` yang sama).

Contoh SDK OpenAI (opsional, butuh paket `openai`):

```js
import OpenAI from 'openai';
const client = new OpenAI({ baseURL: 'http://127.0.0.1:8787/v1', apiKey: process.env.GATEWAY_API_KEY });
const out = await client.chat.completions.create({
  model: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214',
  messages: [{ role: 'user', content: 'Halo!' }],
  reasoning_effort: 'high',
});
console.log(out.choices[0].message.content);
```

---

## 5. Konfigurasi

Berkas: **di dalam folder kerja** — `<folder kerja>/.rp/config.json` (folder `.rp/` dibuat otomatis dan di-`.gitignore`). Tidak ada yang ditulis ke `%APPDATA%`, `~/.config`, atau folder lain di luar proyek. Isinya:

| Berkas di `.rp/` | Isi |
|---|---|
| `config.json` | konfigurasi `rp` / gateway |
| `gateway-threads.json` | peta percakapan gateway → thread River Pilot |
| `usage.jsonl` | catatan pemakaian token tiap permintaan gateway |

Bisa dipindah hanya bila Anda minta: `RP_CONFIG=<path>` atau `RP_STATE_DIR=<folder>` (mis. untuk tes).

`rp config init`, `rp config show`, `rp config path`.

| Kunci | Bawaan | Arti |
|---|---|---|
| `exe` | `""` | path `river-pilot`; kosong = deteksi otomatis |
| `timeoutSecs` | `600` | batas tunggu `say` / `wait` |
| `color` | `"auto"` | `auto` \| `always` \| `never` |
| `lastMessages` | `3` | jumlah pesan `rp last` |
| `eventCount` | `8` | jumlah aktivitas `rp board` |
| `defaultModel` | `""` | model bawaan `rp new` / gateway |
| `defaultEffort` | `""` | effort bawaan `rp new` / gateway |
| `gatewayPort` / `gatewayHost` | `8787` / `127.0.0.1` | alamat `rp serve` |
| `gatewayThread` | `"OpenAI Gateway"` | judul dasar thread gateway |
| `gatewayThreadMode` | `"per-request"` | `per-request` \| `per-user` \| `shared` |
| `gatewayThreadPlacement` | `"backlog"` | placement thread baru setelah balasan (`""` = biarkan) |
| `gatewayCwd` / `gatewayWorktree` / `gatewayFlags` | `""` / `false` / `[]` | opsi thread gateway |
| `gatewayModel` | `""` | model bawaan gateway |
| `gatewayEffort` | `""` | reasoning effort bawaan gateway (`low`/`medium`/`high`/`max`) |
| `gatewayContextWindow` | `0` | context window bawaan thread gateway; `0` = default per model (**DeepSeek & Kimi: 1.000.000 token**, lainnya bawaan River Pilot) |
| `gatewayMaxTokens` | `0` | batas token keluaran bawaan gateway (0 = tanpa batas) |
| `gatewayTimeoutSecs` | `300` | batas tunggu balasan gateway |
| `gatewayApiKey` | `""` | kunci Bearer gateway (diisi `rp key new`; kosong = `rp serve` menolak jalan kecuali `--no-auth`) |
| `gatewayAllowedOrigins` / `gatewayAllowedHosts` | `[]` | origin/host tambahan yang diizinkan (selain loopback) |
| `gatewayAllowedCwds` | `[]` | allowlist folder kerja untuk `rp.cwd` (selain `gatewayCwd`) |
| `gatewayAllowOverrides` | `false` | izinkan klien mengatur `rp.branch`/`rp.worktree`/`rp.flags` |
| `gatewayAllowExternalThreads` | `false` | izinkan `thread_id` menunjuk thread di luar peta gateway |
| `gatewayRateLimitPerMin` | `120` | batas permintaan per menit per kunci/IP (`0` = tanpa batas) |
| `gatewayMaxConcurrent` / `gatewayStreamPollMs` | `64` / `250` | batas permintaan gateway bersamaan; interval poll transkrip (ms) untuk streaming reasoning/konten (`0` = tanpa poll langsung, reasoning + teks dikirim sekaligus di akhir) |
| `usageLog` | `true` | catat token tiap permintaan ke `.rp/usage.jsonl` (dirotasi ke `.1` saat melewati 10 MiB) |

Semua kunci bisa ditimpa lewat env: `RP_CONFIG_<KUNCI_UPPER_SNAKE>` (mis. `RP_CONFIG_GATEWAY_MODEL`), `RP_EXE`, `RP_CONFIG`, `RP_STATE_DIR`, `RP_TARGET`, `GATEWAY_API_KEY`.

Tampilan: di konsol Windows lama (tanpa UTF-8) glyph otomatis diganti ASCII (`* o ~ x`, `-`, `...`); di Windows Terminal/VS Code/Linux/macOS tetap Unicode. Paksa dengan `RP_ASCII=1` atau `RP_ASCII=0`.

---

## 6. Struktur & pengujian

```
bin/rp.js              CLI tipis: parse argumen → registry perintah → kode keluar
src/cli/args.js        parse opsi/flag/fields CLI (berhenti di --)
src/cli/context.js     konteks perintah: klien, harness, ink, out/err, show()
src/cli/io.js          stdin/berkas (@file), stringify, warna
src/cli/help.js        teks bantuan  ·  src/cli/version.js  versi dari package.json
src/cli/registry.js    peta nama perintah → handler
src/cli/commands/*.js  handler per domain: conversation, threads, models, needs, board,
                       runtime, lowlevel, gateway, utility
src/cli/doctor.js      pemeriksaan `rp doctor`
src/client.js          RiverPilot — pembungkus `river-pilot … --json`
src/harness.js         Harness — permukaan API yang sama dengan tool harness (+ HARNESS_MAP)
src/config.js          skema + validasi + baca/tulis config rp
src/paths.js           lokasi folder kerja & state (.rp)
src/exe.js             pencarian executable River Pilot
src/river-config.js    ringkasan config.toml River Pilot (tanpa kredensial)
src/errors.js          kode keluar & kelas error
src/format.js          pemformatan murni (waktu, durasi, lebar kolom, fields act)
src/views.js           tampilan tabel/warna
src/proc.js            eksekusi proses anak (timeout, stdin, batas output)
src/factory.js         createClient()  ·  src/index.js  ekspor publik
src/gateway.js         barrel publik gateway (kontrak impor tetap)
src/gateway/effort.js      level reasoning, alias, thinking → effort
src/gateway/prompt.js      prompt, tools, parsing tool call
src/gateway/tokens.js      estimasi token, pemotongan, trim, usage
src/gateway/thread-map.js  peta percakapan → thread (atomik, validasi, prune)
src/gateway/usage-log.js   catatan pemakaian (.rp/usage.jsonl) + rotasi
src/gateway/storage.js     tulis JSON atomik
src/gateway/http.js        JSON/SSE helper, error HTTP, batas body
src/gateway/security.js    Host/Origin/Bearer/klien
src/gateway/rate-limit.js  rate limit jendela geser
src/gateway/locks.js       kunci per-thread (bebas deadlock)
src/gateway/settings.js    snapshot konfigurasi gateway
src/gateway/routing.js     model & effort, daftar model
src/gateway/model-defaults.js default context window per keluarga model (DeepSeek/Kimi 1M)
src/gateway/threads.js     buat thread, setelan thread, izin thread/cwd/override
src/gateway/conversation.js percakapan, antrean per thread, timeout/busy
src/gateway/stream-poller.js poll transkrip River Pilot selama thread bekerja → delta reasoning/konten
src/gateway/delta-stream.js pilihan tahan/lepas konten (agar JSON tool-call tidak bocor sebagai konten)
src/gateway/completion.js   validasi body, tools wajib, pemotongan, usage
src/gateway/payloads.js     format respons Chat/Completions/Responses (non-stream)
src/gateway/sse.js          sesi SSE Chat/Completions/Responses + rekonsiliasi delta akhir
src/gateway/usage-record.js pencatatan usage per permintaan
src/gateway/routes.js      middleware keamanan + router HTTP
src/gateway/server.js      composition root (merakit modul gateway)
scripts/install.mjs    pemasang PATH (Windows / Linux / macOS)
scripts/lint.mjs       lint: sintaks, tanpa komentar, gaya, batas modul, impor melingkar
scripts/format.mjs     formatter: LF, tanpa spasi akhir, satu baris kosong maksimal
scripts/lib/js-comments.mjs  pemindai komentar string/template/regex
Arah dependensi: CLI → gateway → domain (gateway tidak mengimpor CLI/harness; harness disuntik)
tests/                 node:test — rp + gateway + hardening + cli + streaming
docs/                  audit-2026-12-31.md — hasil audit & rencana remediasi lengkap
.rp/                   config.json, gateway-threads.json, usage.jsonl (state lokal, di-.gitignore)
```

```bash
npm test          # node --test tests/rp.test.js tests/gateway.test.js tests/hardening.test.js tests/cli.test.js tests/streaming.test.js
npm run lint      # sintaks + tanpa komentar + gaya + batas modul + bebas impor melingkar
npm run format    # rapikan gaya (npm run format:check untuk memeriksa saja)
npm run doctor    # cek exe, config, daemon, Chief of Staff, model
```

Kode sumber tidak memuat komentar; dokumentasi perilaku ada di README ini, `rp --help`, dan `docs/`.

---

## 7. Lisensi

[MIT](LICENSE) © Superdev
