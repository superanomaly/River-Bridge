# RiverCLIAPI — `rp`

CLI dan API **Node.js** profesional untuk River Pilot di **Windows, Linux, dan macOS**.

- Semua perintah CLI River Pilot yang ada di harness (`river-pilot cli … --json`) dibungkus jadi perintah `rp` yang rapi, plus API JavaScript yang permukaannya **sama persis dengan tool harness**.
- Bisa mengatur **reasoning / thinking effort** per thread, **tool call** (approve, cancel, kill), **thread**, **akun & provider**, dan **runtime** (daemon, host, target).
- Termasuk **gateway OpenAI-compatible**: `POST /v1/chat/completions` dengan `Authorization: Bearer GATEWAY_API_KEY`.

Tanpa dependensi npm — cukup Node.js ≥ 18.17.

---

## 1. Pemasangan

```bash
git clone <repo> RiverCLIAPI && cd RiverCLIAPI   # atau pakai folder ini langsung
node scripts/install.mjs                          # menambah bin/ ke PATH pengguna
```

- **Windows** — menambahkan `C:\.data\PROJECT\RiverCLIAPI\bin` ke PATH *User* (lewat `[Environment]::SetEnvironmentVariable`), lalu `rp.cmd` bisa dipanggil dari terminal mana pun. Tutup dan buka lagi terminal.
- **Linux / macOS** — membuat symlink `~/.local/bin/rp` dan memberi `chmod +x`. Pastikan `~/.local/bin` ada di `PATH`.

Tanpa memasang apa pun:

```bash
node C:\.data\PROJECT\RiverCLIAPI\bin\rp.js doctor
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
| Model & reasoning | `models` · `model-route` · `model <id> [--model M] [--effort E]` · `effort <id> <level>` |
| Tool call | `approve-request <id> [--request R] [--deny]` · `cancel-tool <id> --call C` · `kill <id> [--with-tools]` |
| Needs you | `needs` · `answer <id> [--question Q --text T --choose O … --skip --answers JSON]` · `approve <id> [--approval A] [--deny]` |
| Runtime & akun | `status` · `runtime` · `daemon <status\|start\|stop\|…>` · `hosts` · `targets` · `target add\|remove` · `search <kata>` · `context <id>` · `history <id>` · `waiting <id>` · `board [--events N]` · `warps` |
| Low level | `act <nama> k=v k:=json` · `workflow <op> [--thread T] k=v` · `backend <metode> k=v` · `call <json\|->` · `exec [--host H] [--stdin] -- <cmd>` · `raw <args…>` · `skill [--memory]` · `setup <dest>` |
| Gateway | `serve [--port 8787] [--host 127.0.0.1] [--key K] [--thread T] [--cwd D] [--timeout N]` |
| Utilitas | `doctor` · `config [show\|path\|init]` · `key [show\|new\|set\|clear]` · `api` · `--help` · `--version` |

Kode keluar sama persis dengan `river-pilot cli`: `0` selesai · `1` gagal · `2` thread butuh Anda · `3` masih jalan saat timeout · `64` pemakaian · `69` River Pilot tak terjangkau/tidak ditemukan · `70` ditolak. Dengan `--json`, `rp` mencetak JSON mentah dari River Pilot.

Contoh:

```bash
rp doctor
rp threads --status running
rp show e3863cc5 -m 3
rp new "Perbaiki bug X" --title "Bug X" --cwd C:\.data\PROJECT\Sismart --model river/deepseek-ai/DeepSeek-V4.1-Flash-1214 --effort high --worktree --wait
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

Tidak ada kunci dari River Pilot yang perlu Anda ambil: gateway memakai daemon River Pilot yang sudah login di mesin ini (sesi akun River disimpan River Pilot sendiri di `%APPDATA%\river-pilot\config.toml`, dan `rp` tidak pernah membacanya). `GATEWAY_API_KEY` adalah **rahasia pilihan Anda sendiri** antara klien dan gateway lokal. Ada tiga cara memasangnya (urutan prioritas):

| Sumber | Cara |
|---|---|
| flag | `rp serve --key <kunci>` |
| env | `GATEWAY_API_KEY=<kunci>` (alias `RP_GATEWAY_API_KEY`, atau `RP_CONFIG_GATEWAY_API_KEY`) |
| config | `rp key new` → mengisi `gatewayApiKey` di `%APPDATA%\rp\config.json` (Linux: `~/.config/rp/config.json`) |

```bash
rp key new                          # buat kunci acak sk-rp-… dan simpan ke config rp
rp key                              # lihat kunci aktif (sumber + 8…4 karakter)
rp key show --reveal                # tampilkan lengkap
rp key set <kunci-pilihan-anda>     # pakai kunci sendiri
rp key clear                        # hapus kunci dari config
rp serve --gen-key                  # buat kunci saat serve jika belum ada
```

Bila tidak ada kunci sama sekali, gateway tetap jalan tetapi **tanpa auth** dan hanya bind `127.0.0.1` (lokal). Begitu kunci ada, setiap request wajib `Authorization: Bearer <kunci>`; tanpa itu dijawab `401 invalid_api_key`.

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
  "usage": {"prompt_tokens": 12, "completion_tokens": 34, "total_tokens": 46, "estimated": true},
  "x_river_pilot": {"thread_id": "…", "outcome": "replied"}
}
```

Rute: `POST /v1/chat/completions` · `POST /v1/completions` · `GET /v1/models` · `GET /v1/threads` · `GET /health`.

### Pemetaan ke harness River Pilot

| Parameter OpenAI | Yang dilakukan |
|---|---|
| `messages` | pesan `system` digabung di depan pesan `user` terakhir, lalu dikirim ke thread River Pilot (`thread new` / `thread send`) dan ditunggu (`thread wait`) |
| `model` | model thread; `"rp"`/`"river-pilot"`/kosong → `gatewayModel` atau `defaultModel` |
| `reasoning_effort` / `reasoning.effort` / `reasoning` (string) | → `--effort`: `none`/`off`/`disabled`/`minimal`/`low`→`low`, `medium`/`high`/`on`/`enabled`→`high`, `xhigh`/`max`→`max` |
| `thinking` | `false` → effort `low` · `true` → `high` · `{type:"disabled"}` → `low` · `{type:"enabled", budget_tokens:N}` → `N<2048 low`, `<8192 high`, selain itu `max` · `{enabled:false}` → `low` |
| `reasoning: { enabled: false }` | → effort `low` (tanpa `reasoning_effort`, `reasoning.enabled`/`budget_tokens` juga dipetakan seperti `thinking`) |
| `stream: true` | SSE `chat.completion.chunk` + `[DONE]` (satu chunk konten; River Pilot menunggu balasan utuh) |
| `user` | tiap pengguna punya thread sendiri, dipetakan di `~/.config/rp/gateway-threads.json` |
| `X-RP-Thread` header / `thread_id` | kirim ke thread tertentu yang sudah ada |
| `rp: { cwd, worktree, branch, flags, effort, model, thread, timeout }` | opsi tambahan harness untuk thread baru (`flags` = flag ekstensi thread) |
| `tools` | dijalankan oleh harness thread itu sendiri (tool River Pilot); panggilan tool dari klien tidak dieksekusi gateway |

Perilaku thread:

- Tanpa `user` dan tanpa `X-RP-Thread`, semua permintaan memakai satu thread bersama berjudul `gatewayThread` (bawaan `OpenAI Gateway`), dibuat otomatis saat permintaan pertama dan dipakai ulang sesudahnya (`thread send`).
- Permintaan untuk thread yang sama diserialkan (antre) agar tidak bertabrakan.
- `usage` adalah **perkiraan** (± 4 karakter per token) — River Pilot tidak melaporkan token.
- Bila thread melewati timeout, gateway menjawab `finish_reason: "length"` dengan `x_river_pilot.outcome: "timeout"` dan thread tetap jalan; panggil lagi dengan `X-RP-Thread` yang sama untuk mengambil hasilnya nanti.
- Bila thread berhenti untuk minta **izin tool call** atau **jawaban** (Needs you, kode keluar 2), gateway tidak error: jawaban berisi `x_river_pilot.outcome: "needs_you"` plus `question`/`approval`, dan `content` menjelaskan yang ditanyakan. Selesaikan dengan `rp approve <thread> --approval <id>` atau `rp answer <thread> …`, lalu kirim ulang dengan thread yang sama.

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

Berkas: `~/.config/rp/config.json` (Linux/macOS) atau `%APPDATA%\rp\config.json` (Windows) — `rp config init`, `rp config show`, `rp config path`.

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
| `gatewayThread` | `"OpenAI Gateway"` | judul thread bersama gateway |
| `gatewayCwd` / `gatewayWorktree` / `gatewayFlags` | `""` / `false` / `[]` | opsi thread gateway |
| `gatewayModel` | `""` | model bawaan gateway |
| `gatewayApiKey` | `""` | kunci Bearer gateway (diisi `rp key new`; kosong = tanpa auth) |

Semua kunci bisa ditimpa lewat env: `RP_CONFIG_<KUNCI_UPPER_SNAKE>` (mis. `RP_CONFIG_GATEWAY_MODEL`), `RP_EXE`, `RP_CONFIG`, `RP_TARGET`, `GATEWAY_API_KEY`.

Tampilan: di konsol Windows lama (tanpa UTF-8) glyph otomatis diganti ASCII (`* o ~ x`, `-`, `...`); di Windows Terminal/VS Code/Linux/macOS tetap Unicode. Paksa dengan `RP_ASCII=1` atau `RP_ASCII=0`.

---

## 6. Struktur & pengujian

```
bin/rp.js        CLI (juga bin/rp untuk POSIX dan bin/rp.cmd untuk Windows)
src/client.js    RiverPilot — pembungkus `river-pilot … --json`
src/harness.js   Harness — permukaan API yang sama dengan tool harness (+ HARNESS_MAP)
src/gateway.js   server OpenAI-compatible (http bawaan Node)
src/config.js    config rp, pencarian exe, ringkasan config.toml (tanpa kredensial)
src/views.js     tampilan tabel/warna
src/format.js    pemformatan murni (waktu, durasi, fields act)
src/proc.js      eksekusi proses anak (timeout, stdin, lintas OS)
scripts/install.mjs  pemasang PATH (Windows / Linux / macOS)
tests/           node:test — rp.test.js (28) + gateway.test.js (16)
```

```bash
npm test        # node --test tests/rp.test.js tests/gateway.test.js → 44 lulus
npm run doctor  # cek exe, config, daemon, Chief of Staff, model
```
