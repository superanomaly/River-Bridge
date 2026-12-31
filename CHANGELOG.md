# Changelog

Semua perubahan penting proyek ini dicatat di sini. Format mengikuti Keep a Changelog;
versi mengikuti SemVer.

## [2.4.0] — 2026-12-31

Context window default 1M untuk DeepSeek & Kimi, reasoning/thinking selaras, dan pemindahan model antar akun/provider yang aman.

### Baru & perbaikan
- **Default context window 1.000.000 token untuk DeepSeek dan Kimi** (`src/gateway/model-defaults.js`): bila permintaan tidak menyebut `context_window` dan `gatewayContextWindow` 0, gateway memakai 1M untuk trimming prompt, melaporkannya di `GET /v1/models` (`context_window`), di `x_river_pilot.context_window`, dan menerapkannya ke thread River Pilot (`act set_model contextWindow:=1000000`) **segera setelah thread dibuat** (sebelum `wait`), bukan setelah balasan.
- **Bug diperbaiki**: berpindah model/effort pada thread yang sudah ada mengirim `act set_model` tanpa `contextWindow`, sehingga River Pilot mengosongkan context window thread (kembali `null`). Patch kini selalu menyertakan `contextWindow` bila ada nilai berlaku; permintaan berikutnya tanpa `context_window` mengembalikan thread ke default 1M.
- **Bug diperbaiki**: state thread yang dibuat tanpa model terpetakan (`model: null`) tidak bisa dipindah ke model eksplisit karena syarat `state.model && ...`; sekarang perbandingan langsung.
- Alias `rp`/`river-pilot`/`openai-gateway` memakai model default aktif River Pilot (`backend model_route`, di-cache) sehingga default 1M juga berlaku untuk alias; gagal `model_route` → fallback tanpa context window.
- `context_window` eksplisit > `gatewayContextWindow` > default model. Effort/thinking (`reasoning_effort`, `reasoning.effort`, `thinking`, `rp.effort`) dipetakan ke level yang didukung model (`medium` → `high` pada `low/high/max`).
- `rp models` menampilkan kolom **CONTEXT** (`1M`), `README` OpenCode contoh menyertakan `"reasoning": true` (blok Thinking + pemilih effort) dan documented multi akun/provider.
- `tests/context.test.js` (11 tes): default model, `/v1/models` context_window, penerapan sebelum wait, override eksplisit/config, alias rp + modelRoute gagal, multi akun/provider (list + routing + pindah model di thread yang sama), state lama `model: null`.
- Terverifikasi live terhadap River Pilot: DeepSeek & Kimi thread `contextWindow: 1000000`, reasoning+content streaming keduanya (Kimi 9 delta reasoning), pindah DeepSeek ↔ Kimi di thread yang sama tetap 1M, `context_window: 200000` eksplisit lalu kembali 1M, `thinking` budget 4096 → effort high, 2 user paralel → 2 thread 1M.

## [2.3.0] — 2026-12-31

Streaming reasoning + konten bertahap untuk klien OpenAI-compatible (OpenCode, dsb.).

### Baru
- **Reasoning di-stream**: selama thread River Pilot bekerja, gateway mem-poll transkrip (`transcript_page`) tiap `gatewayStreamPollMs` (bawaan 250 ms, `0` = mati) dan mengirim `delta.reasoning_content` bertahap untuk item `reasoning`, diikuti `delta.content` bertahap untuk item `assistant`. Non-stream: `message.reasoning_content`; `/v1/responses`: item `reasoning` + event `response.reasoning_summary_text.delta` / `response.output_text.delta`.
- Modul baru: `src/gateway/stream-poller.js` (poller transkrip → delta), `src/gateway/delta-stream.js` (tahan konten selama mungkin tool-call JSON; `holdAlways` untuk `tool_choice` wajib; batas aman `max_tokens`), `src/gateway/sse.js` (sesi SSE Chat/Completions/Responses dengan rekonsiliasi sisa delta di akhir).
- `gatewayStreamPollMs` di config (0–5000 ms, bawaan 250).
- `/v1/completions` stream ikut mengirim teks bertahap; error upstream di dalam stream sekarang disensor (pesan generik + ref) seperti respons non-stream.
- `tests/streaming.test.js` (7 tes): delta emitter, poller transkrip, streaming bertahap reasoning+konten, `max_completion_tokens`/tools, `gatewayStreamPollMs=0`, Responses reasoning.
- Terverifikasi dengan OpenCode nyata (`opencode run --thinking`): `Thinking:` muncul dari `reasoning_content`, stream ditutup `[DONE]` + usage.

## [2.2.0] — 2026-12-31

Refactor arsitektur: modul per tanggung jawab, kode sumber tanpa komentar, lint + formatter.

### Dipecah (SRP, batas modul jelas)
- `src/gateway.js` (1.800+ baris) → `src/gateway/*.js`: effort, prompt, tokens, thread-map, usage-log, storage, http, security, rate-limit, locks, settings, routing, threads, conversation, completion, payloads, usage-record, routes, server. `src/gateway.js` kini barrel publik (kontrak impor tetap).
- `bin/rp.js` (1.100+ baris) → `src/cli/`: args, io, context, help, version, registry, doctor, `commands/*` per domain (conversation, threads, models, needs, board, runtime, lowlevel, gateway, utility). Entry `bin/rp.js` tinggal 41 baris.
- `src/config.js` → `src/paths.js` + `src/exe.js` + `src/river-config.js` (re-export dari config agar impor lama tetap jalan).
- `src/index.js` memakai `createClient` dari `src/factory.js` (satu sumber pembuatan klien).
- `src/harness.js`: helper `windowsCommandLine`, `promptTooLong`, pengumpul id approval terpusat; `src/proc.js`: kolektor stdout/stderr bersama; `src/format.js` & `src/views.js`: konstanta lebar kolom, tabel rentang lebar karakter.
- Arah dependensi: CLI → gateway → domain; modul gateway tidak mengimpor CLI/client/harness (harness disuntik).

### Perbaikan perilaku
- `rp new --stdin` / `rp send --stdin` dan `@file` kini benar-benar terpasang (helper-nya sebelumnya ada tetapi tidak dipanggil dari perintah).
- `rp new`, `rp model --effort`, `rp effort` memvalidasi level effort di CLI (UsageError sebelum memanggil River Pilot).
- `--context-window` harus bilangan bulat > 0.
- `setConfigValue`/`unsetConfigValue` menolak menimpa berkas config yang JSON-nya rusak (sebelumnya diam-diam ditimpa objek kosong).
- `ThreadMap`/`UsageLog` memvalidasi entri saat dibaca dan melaporkan error baca/parse lewat `onError` → `server.errors` (tidak ditelan diam-diam).
- `readRiverConfigSummary` hanya mengembalikan `null` untuk berkas tidak ada; error lain dilempar.
- `rp last`/`rp chief "pesan"` tidak lagi memanggil `chief` sia-sia saat mengirim pesan.
- `install.mjs` fallback wrapper memakai kutip tunggal shell yang benar (path dengan `"`/`$`/`'`).
- stdin CLI (`rp exec --stdin`, `rp call -`, `rp new/send --stdin`/`-`) dibaca lewat stream, bukan `readFileSync(0)`: di Linux/Node 20+ `readFileSync(0)` bisa melempar `EAGAIN` pada pipe dan dulu dianggap stdin kosong sehingga batas 1 MiB lolos diam-diam; sekarang stdin besar selalu ditolak dengan pesan jelas.

### Gaya & alat
- Semua komentar dihapus dari kode sumber (shebang dipertahankan); dokumentasi ada di README, `rp --help`, dan `docs/`.
- `scripts/lint.mjs` (menggantikan `scripts/check.mjs`): `node --check`, tanpa komentar, tanpa tab/spasi akhir/CRLF, final newline, maksimal satu baris kosong, tanpa `console.*` di `src/`, batas modul gateway, tanpa impor melingkar.
- `scripts/format.mjs`: LF, tanpa spasi akhir, satu baris kosong maksimal, final newline (`--check` untuk CI).
- `tests/cli.test.js` (7 tes): argumen, `@file`, registry perintah, konteks CLI; total 103 tes.
- CI: `npm run lint`, `npm run format:check`, `npm test` di Node 18/20/22/24 × Windows/Linux; memakai `actions/checkout@v7` dan `actions/setup-node@v7` (runtime node24, tanpa peringatan deprecation).

## [2.1.0] — 2026-12-31

Hardening keamanan, perbaikan kontrak API, keandalan state, dan kualitas — hasil audit
47 temuan (`docs/audit-2026-12-31.md`).

### Keamanan (Fase 0)
- `rp serve` sekarang **wajib kunci**: menolak berjalan tanpa `gatewayApiKey`/`GATEWAY_API_KEY`/`--key`/`--gen-key`.
  `--no-auth` eksplisit hanya untuk loopback; bind `--host` non-loopback tanpa kunci ditolak.
- Request lintas-origin/CSRF ditolak: POST wajib `Content-Type: application/json`, `Origin` asing/`null` ditolak,
  `Host` non-loopback ditolak kecuali terdaftar (`gatewayAllowedHosts`/`gatewayAllowedOrigins`), CORS tidak lagi `*`.
- `thread_id`/`X-RP-Thread` hanya thread yang tercatat gateway (lainnya `400 invalid_request`, kecuali `gatewayAllowExternalThreads`).
- `rp.cwd` dibatasi `gatewayCwd`/`gatewayAllowedCwds`; `rp.branch`/`rp.worktree`/`rp.flags` butuh `gatewayAllowOverrides`.
- Kunci disamarkan di `rp config show` dan `rp key show --json` (hanya `--reveal` menampilkan penuh); mode `600` di POSIX.
- `rp doctor`: Chief of Staff hanya informasi (tidak gagal bila di-rename/retire).

### Kontrak API (Fase 1)
- Validasi `model` (`404 model_not_found`) dan `reasoning_effort` (`400`); effort dipetakan ke level terdekat yang didukung model.
- Perubahan `model`/`effort` diterapkan pada thread lama lewat `setModel` sebelum `send`.
- Role `developer` diperlakukan sebagai `system` di Chat Completions (konsisten dengan Responses).
- `/v1/completions` mendukung `stream: true` (SSE + `[DONE]`); semua SSE mengirim header segera + heartbeat 15 dtk.
- `max_output_tokens` → Responses `status: "incomplete"` + `incomplete_details.reason: "max_output_tokens"`.
- Timeout thread → `504 gateway_timeout` (bukan `finish_reason: "length"`); thread ditandai sibuk (`409`).
- Error upstream → `502 upstream_error` generik + `x_river_pilot.ref` (detail hanya ke log internal).

### State & konkurensi (Fase 2)
- Kunci per-thread dinormalisasi lintas `key:` dan `thread:` → tidak ada `thread send` ganda untuk thread yang sama.
- `ThreadMap` cache + tulis atomik + `prune()`; `UsageLog` rotasi ke `.1` saat melewati batas (10 MiB).
- `context_window` yang ditolak model pada thread baru → `400` (tidak lagi ditelan).
- Rate limit (`gatewayRateLimitPerMin`, default 120/menit) + `Retry-After`, batas permintaan bersamaan (`gatewayMaxConcurrent`, default 64).
- Body > 10 MiB → `413` JSON; shutdown menutup koneksi keep-alive/SSE (`closeAllConnections`, timeout header/keep-alive).
- Validasi config (`validateConfig`/`validateValue`) dengan peringatan; tulis config atomik; `RP_CONFIG` memindahkan state.

### Prompt, token, tools, CLI (Fase 3)
- Prompt panjang dikirim lewat **stdin** (`thread new/send … -`) — tidak lagi kena `ENAMETOOLONG`; guard 1 MiB sebelum spawn.
- `trimMessages` memotong pesan terakhir yang melebihi anggaran (penanda `[dipotong]`), tidak memutus surrogate pair.
- `parseToolCalls` hanya menerima JSON penuh dengan nama alat terdaftar & argumen valid; `tool_choice: "required"` memaksa satu percobaan ulang lalu `422 tool_call_required`.
- `rp new`/`rp send` menerima `--stdin` dan `@file`.
- Flag global CLI berhenti di `--`; `--json`/`--target` disisipkan sebelum `--` (tidak menembus perintah anak).
- `rp exec` di Windows menggabungkan beberapa argumen menjadi satu baris perintah PowerShell yang aman (sebelumnya parse error dari River Pilot); `rp exec --stdin`/`rp call -` dibatasi 1 MiB dengan pesan jelas.
- `approveRequest` menolak menebak bila ada >1 permintaan tertunda (butuh `--request`).

### Kualitas & dokumentasi (Fase 4)
- `format.js`: lebar tampilan sadar code point/CJK, `clip` aman surrogate; konten pengguna tidak di-ASCII-kan.
- `proc.js`: batas ukuran output (`maxOutputBytes`) + status `truncated`.
- `scripts/install.mjs`: backup `rp` lama, escaping aman, validasi path; `LICENSE` (MIT), `CHANGELOG.md`, `.github/workflows/ci.yml`, `npm run lint`.
- README diselaraskan dengan perilaku nyata; `docs/audit-2026-12-31.md` memuat audit & rencana remediasi.

## [2.0.0] — 2026-12-31
- Port Python → Node.js murni (zero dependency, ESM, Node ≥ 18.17).
- Gateway OpenAI-compatible: `/v1/chat/completions`, `/v1/responses`, `/v1/completions`, `/v1/models`, `/v1/usage`, `/v1/threads`, `/health`.
- Function calling, streaming SSE + usage, `context_window`/`max_tokens`, reasoning `low|medium|high|max`, pencatatan token `.rp/usage.jsonl`, concurrency per-user thread map.
- Semua config/state dipindah ke `<folder kerja>/.rp/`.

## [1.0.0] — 2026-12-31
- Rilis awal: CLI `rp` (Python) + API pembungkus `river-pilot cli --json`.
