# RiverCLIAPI — `rp`

Antarmuka baris perintah **profesional** untuk River Pilot, dibangun di atas
`river-pilot cli ... --json`. Satu berkas Python (`rp.py`), tanpa dependensi
luar, plus shim Windows (`rp.cmd`) dan API Python yang bisa diimpor.

Yang ditambahkan di atas `river-pilot cli` mentah:

| | `river-pilot cli` | `rp` |
|---|---|---|
| Keluaran | JSON mentah / teks | tabel & blok berwarna, sejajar, ringkas |
| `chief "halo"` | perlu `--wait --json` lalu diurai sendiri | `rp say "halo"` langsung cetak balasan |
| Kode keluar | 0/1/2/3/64/69/70 | sama, diteruskan apa adanya |
| Konfigurasi | flag tiap perintah | `~/.config/rp/config.json` |
| Pemakaian dari skrip | subprocess + parsing JSON | `from rp import RiverPilot` |

## Instalasi

Prasyarat: Python 3.10+ (mesin ini punya 3.12) dan `river-pilot` (di
`C:\Users\HP\AppData\Local\River Pilot\river-pilot.exe`, sudah masuk PATH).

Agar `rp` bisa dipanggil dari terminal mana pun, tambahkan folder proyek ini ke
PATH pengguna (sekali saja, tanpa Administrator):

```powershell
powershell -ExecutionPolicy Bypass -File C:\.data\PROJECT\RiverCLIAPI\install.ps1
```

Lalu **tutup dan buka lagi** terminal, dan cek dengan `rp doctor`.
Tanpa menambah PATH pun bisa: `C:\.data\PROJECT\RiverCLIAPI\rp.cmd say "halo"`.

`rp` mencari executable River Pilot lewat urutan: `RP_EXE` → `RIVER_PILOT_EXE`
→ `exe` di config → `river-pilot` di PATH → `%LOCALAPPDATA%\River Pilot\river-pilot.exe`.

## Perintah

```text
rp say "halo"                 kirim ke Chief of Staff, tunggu & cetak balasan  (--wait bawaan)
rp say --no-wait "halo"       kirim saja
rp say --timeout 30 "halo"    batasi tunggu 30 dtk (keluar 3 bila belum selesai)
rp say --thread <id> "halo"   pilih thread yang bertindak, bila ada beberapa
rp last [-n 3]                pesan terakhir Chief of Staff (alias: rp chief)
rp threads [filter]           daftar thread       (alias: rp ls)
     --warp <nama|id>  --placement active|backlog|retired  --status running|idle|...
     --unread          --needs-human
rp needs                      daftar yang menunggu Anda di Needs you
rp warps                      daftar warp + jumlah thread
rp status                     ringkasan daemon + papan (satu layar)
rp board [--events 8]         papan lengkap + aktivitas terbaru
rp doctor                     periksa exe, config, daemon, koneksi, Chief of Staff
rp config [show|init|path]    lihat / tulis / lokasi konfigurasi
rp raw <argumen...>           teruskan langsung ke `river-pilot cli`
```

Opsi global: `--json` (keluaran JSON mentah), `--no-color`, `--exe <path>`,
`--config <path>`, `--version`.

### Contoh

```text
> rp say "halo"
Chief of Staff · 10:31
────────────────────────────────────────────────
Halo! Chief of Staff di sini — sudah aktif dan menunggu.
...

> rp threads
STATUS     JUDUL             WARP   PLACE   ID        TERAKHIR
─────────  ────────────────  ─────  ──────  ────────  ───────────
● running  Chief of Staff    Staff  active  e3863cc5  2 mnt lalu
○ idle     Memahami Project  Staff  active  d1aa012c  8 mnt lalu
```

### Kode keluar

Sama dengan `river-pilot cli`, aman untuk dirantai di skrip:

| kode | arti |
|---:|---|
| 0 | selesai |
| 1 | gagal atau dihentikan |
| 2 | thread menunggu keputusan Anda (question/approval) |
| 3 | masih berjalan saat `--timeout` |
| 64 | pemakaian salah (mis. pesan kosong) |
| 69 | River Pilot tidak dapat dihubungi / daemon mati |
| 70 | River Pilot menolak permintaan |

## Konfigurasi

Lokasi: `~/.config/rp/config.json` (Windows: `C:\Users\HP\.config\rp\config.json`),
bisa ditimpa dengan `--config` atau env `RP_CONFIG`. Buat dengan `rp config init`.

| kunci | bawaan | arti |
|---|---|---|
| `exe` | `""` | path `river-pilot.exe`; kosong = deteksi otomatis |
| `timeout_secs` | `600` | batas tunggu bawaan `rp say` |
| `color` | `"auto"` | `auto` (hanya di terminal) · `always` · `never` |
| `last_messages` | `3` | jumlah pesan untuk `rp last` |
| `event_count` | `8` | jumlah aktivitas untuk `rp board` |

## API Python

```python
from rp import RiverPilot

api = RiverPilot()                       # atau RiverPilot(exe="C:\\...\\river-pilot.exe")

# bicara ke Chief of Staff (balasan JSON utuh dari CLI)
res = api.chief_say("halo", wait=True, timeout=120)
print(res.code, res.payload)

# data lain
threads = api.threads(warp="Staff", status="running").payload
needs   = api.needs().payload
warps   = api.warps().payload
board   = api.board().payload
daemon  = api.daemon_status().payload

# perintah mentah
res = api.cli("thread", "show", "<id>", "--messages", "5")
print(res.stdout)
```

Setiap metode mengembalikan `CLIResult(code, payload, stdout, stderr)`;
`payload` adalah JSON yang sudah diurai atau `None`. Panggilan yang tidak
mengenali kunci `reply` dapat memakai `rp.extract_reply(res.payload)`.

## Pengembangan & uji

```powershell
cd C:\.data\PROJECT\RiverCLIAPI
python -m unittest discover -s tests -v
```

Uji unit memakai `StubRiverPilot` (tanpa memanggil River Pilot sungguhan).
Pemeriksaan langsung ke daemon bisa dengan `rp doctor`.

## Struktur

```text
RiverCLIAPI/
  rp.py                 pustaka + CLI (satu berkas, stdlib saja)
  rp.cmd                shim Windows agar `rp` bisa dipanggil dari cmd/PowerShell
  install.ps1           menambahkan folder ini ke PATH pengguna
  tests/test_rp.py      uji unit (unittest)
  README.md
```

## Catatan

- `rp say` dengan `--wait` memakai `--timeout` CLI (bawaan 600 dtk); batas
  subprocess diberi kelonggaran 30 dtk. Bila keluar 3, lanjutkan dengan
  `river-pilot cli thread wait <thread> <request> --json --timeout 1800`.
- Bila thread menunggu keputusan (kode 2), `rp` menampilkan pertanyaannya dan
  menyarankan `rp needs`; jawab lewat `river-pilot cli answer <thread> ...`.
- Keluaran memakai UTF-8; di Windows terminal modern karakter kotak/ikon tampil
  normal.
