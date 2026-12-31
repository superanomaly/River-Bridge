# Changelog

Semua perubahan penting proyek ini dicatat di sini. Format mengikuti Keep a Changelog;
versi mengikuti SemVer.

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
