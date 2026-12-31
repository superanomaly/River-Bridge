import { VERSION } from './version.js';

export const HELP = `rp ${VERSION} — CLI & API River Pilot untuk Windows, Linux, macOS

Pakai: rp [opsi global] <perintah> [argumen...]

OPSI GLOBAL
  --json            cetak JSON mentah dari River Pilot
  --no-color        matikan warna
  --exe <path>      path river-pilot (bawaan: deteksi otomatis)
  --config <path>   berkas konfigurasi rp (bawaan: <folder kerja>/.rp/config.json)
  --target <nama>   pakai target ini dari ~/.config/river-pilot/cli.toml
  -h, --help        bantuan  ·  -v, --version  versi

PERCAKAPAN (Chief of Staff)
  say <pesan>                 kirim ke Chief of Staff, tunggu balasan (--no-wait, --timeout N, --thread T, --key K)
  last [-n N]                 pesan terakhir Chief of Staff (alias: chief)

THREAD
  threads                     daftar thread (--warp W --status S --placement P --unread --needs-human)  (alias: ls)
  show <thread> [-m N]        detail + pesan terakhir
  new <pesan|-> [--stdin | @file]  thread baru (--title --cwd --model --effort --worktree --branch --host --key --flag --wait)
  send <thread> <pesan|-> [--stdin | @file]  kirim pesan (--steer --wait --key)
  wait <thread> <request>     tunggu balasan request (--timeout N)
  stop <thread>               hentikan turn yang berjalan
  move <thread> [active|backlog|retired] [--warp W]
  rename <thread> <judul>
  flag <thread> <flag> [--off]
  transcript <thread> [--before N] [--limit N]

MODEL, REASONING, TOOL CALL
  models                      daftar model + level effort (reasoning) yang diizinkan
  model-route                 rute model aktif (provider, endpoint, api, akun)
  model <thread> [--model M] [--effort E] [--context-window N]   atur model, reasoning effort, context window
  effort <thread> <level>     atur reasoning effort saja
  approve-request <thread> [--request ID] [--deny]   izinkan/tolak permintaan tool call
  cancel-tool <thread> --call ID                     batalkan tool call
  kill <thread> [--with-tools]                       hentikan thread (+ tool-nya)

KEPUTUSAN MANUSIA (Needs you)
  needs                       yang menunggu Anda
  answer <thread> [--question ID] [--text T] [--choose O ...] [--skip] [--answers JSON]
  approve <thread> [--approval ID] [--deny]

RUNTIME & AKUN
  status                      ringkasan runtime (daemon + host + thread + chief)
  runtime                     daemon status + host + model + akun
  daemon <status|...>         teruskan ke \`river-pilot daemon\`
  hosts                       host sendiri + host tertaut
  targets                     target cli.toml yang dikonfigurasi
  target <add|remove> ...     kelola target
  search <kata>               cari transkrip semua thread
  context <thread>            skill & dokumen yang dimuat thread
  history <thread>            jumlah pesan transkrip
  waiting <thread>            antrean & permintaan tertunda
  board [--events N] [--limit N]   Status Board
  warps                       daftar warp + jumlah thread

LANTAI RENDAH (sama persis dengan harness)
  act <nama> k=v k:=json ...   act apa pun yang dilakukan jendela
  workflow <op> [--thread T] k=v ...  operasi workflow
  backend <metode> k=v ...     metode backend apa pun
  call <json|->                panggilan sesi mentah (transcript_page, ...)
  exec [--host H] [--stdin] -- <perintah...>   jalankan perintah di host
  raw <args...>                teruskan langsung ke \`river-pilot cli\`
  skill [--memory]             cetak skill panduan CLI  ·  setup <dest>  skrip pemasangan remote

UTILITAS
  doctor                      cek exe, config, daemon, Chief of Staff, model
  config [show|path|init|set|unset]   kelola konfigurasi rp (show: rahasia disensor; --reveal untuk lengkap)
  key [show] [--reveal]       lihat kunci API gateway (sumber: env GATEWAY_API_KEY atau config gatewayApiKey)
  key new [--reveal]          buat kunci acak sk-rp-… dan simpan ke config rp (ditampilkan tersensor)
  key set <kunci>             simpan kunci pilihan Anda  ·  key clear  hapus kunci
  api                         peta padanan tool harness → perintah rp → metode API
  serve [--port 8787] [--host 127.0.0.1] [--key K] [--gen-key] [--no-auth] [--thread T] [--cwd D] [--timeout N]
                              jalankan gateway OpenAI-compatible (/v1/chat/completions, /v1/completions, /v1/responses, /v1/models,
                              /v1/threads, /v1/usage, /health). Kunci wajib (config gatewayApiKey / GATEWAY_API_KEY / --key / --gen-key);
                              --no-auth eksplisit hanya untuk loopback; --host non-loopback tanpa kunci ditolak.
  usage [--limit N] [--json]  catatan pemakaian token gateway (.rp/usage.jsonl) + ringkasan per model/user

Kode keluar sama dengan CLI River Pilot: 0 selesai · 1 gagal · 2 butuh Anda · 3 masih jalan · 64 pemakaian · 69 tak terjangkau · 70 ditolak.
`;
