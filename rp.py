#!/usr/bin/env python3
"""rp — antarmuka baris perintah profesional untuk River Pilot.

Membungkus `river-pilot cli ... --json` dengan keluaran rapi berwarna, kode
keluar yang konsisten, konfigurasi yang bisa disunting, dan API Python yang
bisa diimpor (kelas ``RiverPilot``). Tidak ada dependensi di luar pustaka
standar Python 3.10+.

Pemakaian singkat::

    rp say "halo"            kirim pesan ke Chief of Staff lalu cetak balasannya
    rp last -n 3             tampilkan pesan terakhir Chief of Staff
    rp threads               daftar thread (filter: --warp --status --unread ...)
    rp needs                 daftar yang menunggu Anda di Needs you
    rp warps                 daftar warp beserta jumlah thread
    rp status                ringkasan daemon + papan
    rp board                 papan status lengkap dengan aktivitas terbaru
    rp doctor                periksa exe, daemon, dan koneksi
    rp config init           tulis berkas konfigurasi bawaan
    rp raw <argumen...>      teruskan langsung ke `river-pilot cli`

Pemakaian sebagai API::

    from rp import RiverPilot

    api = RiverPilot()
    hasil = api.chief_say("halo", wait=True, timeout=120)
    print(hasil.payload["reply"] if isinstance(hasil.payload, dict) else hasil.stdout)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Sequence

__version__ = "1.0.0"

# Kode keluar yang sama dengan river-pilot CLI, agar bisa dirantai di skrip.
EXIT_OK = 0
EXIT_FAIL = 1
EXIT_NEEDS_YOU = 2
EXIT_STILL_RUNNING = 3
EXIT_USAGE = 64
EXIT_UNREACHABLE = 69
EXIT_REFUSED = 70

ANSI = {
    "reset": "\033[0m",
    "bold": "\033[1m",
    "dim": "\033[2m",
    "red": "\033[31m",
    "green": "\033[32m",
    "yellow": "\033[33m",
    "blue": "\033[34m",
    "magenta": "\033[35m",
    "cyan": "\033[36m",
    "gray": "\033[90m",
}
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")

STATUS_STYLES: dict[str, tuple[str, ...]] = {
    "running": ("cyan", "bold"),
    "delegating": ("blue", "bold"),
    "waiting": ("magenta", "bold"),
    "idle": ("gray",),
    "failed": ("red", "bold"),
    "disconnected": ("red",),
    "killed": ("gray",),
}
STATUS_ICONS = {
    "running": "●",
    "delegating": "◐",
    "waiting": "◔",
    "idle": "○",
    "failed": "✕",
    "disconnected": "⊘",
    "killed": "×",
}

DEFAULT_CONFIG: dict[str, Any] = {
    "exe": "",            # path river-pilot.exe; kosong = deteksi otomatis
    "timeout_secs": 600,  # batas tunggu `rp say --wait`
    "color": "auto",      # auto | always | never
    "last_messages": 3,   # jumlah pesan yang ditampilkan `rp last`
    "event_count": 8,     # jumlah aktivitas di `rp board`
}


# --------------------------------------------------------------------------- #
# Utilitas kecil
# --------------------------------------------------------------------------- #

def enable_ansi() -> None:
    """Nyalakan pemrosesan ANSI di konsol Windows (tidak berefek di pipe)."""
    if os.name != "nt":
        return
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        for handle_id in (-11, -12):  # stdout, stderr
            handle = kernel32.GetStdHandle(handle_id)
            mode = ctypes.c_ulong()
            if kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
                kernel32.SetConsoleMode(handle, mode.value | 0x0004)
    except Exception:  # pragma: no cover - konsol non-standar
        pass


def strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text)


def display_width(text: str) -> int:
    return len(strip_ansi(str(text)))


def clip(text: str, limit: int) -> str:
    text = str(text)
    if limit <= 0 or len(text) <= limit:
        return text
    return text[: max(1, limit - 1)].rstrip() + "…"


class Ink:
    """Pewarna teks; semua fungsi render menerima objek ini."""

    def __init__(self, enabled: bool):
        self.enabled = enabled

    def paint(self, text: str, *styles: str) -> str:
        if not self.enabled or not styles:
            return str(text)
        prefix = "".join(ANSI[s] for s in styles if s in ANSI)
        return f"{prefix}{text}{ANSI['reset']}" if prefix else str(text)


def _parse_iso(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def fmt_time(value: Any, now: datetime | None = None) -> str:
    dt = _parse_iso(value)
    if dt is None:
        return "-"
    local = dt.astimezone()
    now = now or datetime.now().astimezone()
    if local.date() == now.date():
        return local.strftime("%H:%M")
    if local.year == now.year:
        return local.strftime("%d %b %H:%M")
    return local.strftime("%d %b %Y %H:%M")


def fmt_relative(value: Any, now: datetime | None = None) -> str:
    dt = _parse_iso(value)
    if dt is None:
        return "-"
    now = now or datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    secs = (now - dt).total_seconds()
    if secs < -60:
        return fmt_time(value)
    if secs < 45:
        return "baru saja"
    if secs < 3600:
        return f"{int(secs // 60)} mnt lalu"
    if secs < 86400:
        return f"{int(secs // 3600)} j lalu"
    if secs < 86400 * 7:
        return f"{int(secs // 86400)} h lalu"
    return fmt_time(value)


def fmt_duration(seconds: Any) -> str:
    try:
        secs = int(max(0.0, float(seconds)))
    except (TypeError, ValueError):
        return "-"
    days, rem = divmod(secs, 86400)
    hours, rem = divmod(rem, 3600)
    minutes, secs_left = divmod(rem, 60)
    parts: list[str] = []
    if days:
        parts.append(f"{days} hr")
    if hours:
        parts.append(f"{hours} j")
    if minutes:
        parts.append(f"{minutes} mnt")
    if not parts:
        parts.append(f"{secs_left} dtk")
    return " ".join(parts)


def pick(data: dict, *keys: str) -> Any:
    for key in keys:
        if key in data and data[key] not in (None, "", [], {}):
            return data[key]
    return None


def as_text(value: Any) -> str:
    """Ubah nilai JSON apa pun menjadi teks pendek yang manusiawi."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float, bool)):
        return str(value)
    if isinstance(value, dict):
        for key in ("title", "name", "label", "text", "question", "id"):
            v = value.get(key)
            if isinstance(v, str) and v:
                return v
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (list, tuple)):
        return " · ".join(as_text(v) for v in value if as_text(v))
    return str(value)


# --------------------------------------------------------------------------- #
# Konfigurasi & pencarian executable
# --------------------------------------------------------------------------- #

def config_path() -> Path:
    override = os.environ.get("RP_CONFIG")
    if override:
        return Path(override).expanduser()
    return Path.home() / ".config" / "rp" / "config.json"


def load_config() -> dict[str, Any]:
    cfg: dict[str, Any] = dict(DEFAULT_CONFIG)
    path = config_path()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return cfg
    except Exception as exc:  # JSON rusak, dsb.
        print(f"rp: peringatan: {path} tidak bisa dibaca ({exc}); memakai bawaan", file=sys.stderr)
        return cfg
    if isinstance(data, dict):
        for key in DEFAULT_CONFIG:
            if key in data:
                cfg[key] = data[key]
    return cfg


def save_default_config(force: bool = False) -> Path:
    path = config_path()
    if path.exists() and not force:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(DEFAULT_CONFIG, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return path


def find_exe(cfg: dict[str, Any] | None = None) -> str | None:
    candidates: list[str] = []
    for env in ("RP_EXE", "RIVER_PILOT_EXE"):
        value = os.environ.get(env)
        if value:
            candidates.append(value)
    if cfg and cfg.get("exe"):
        candidates.append(str(cfg["exe"]))
    for name in ("river-pilot", "river-pilot.exe"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    local = os.environ.get("LOCALAPPDATA")
    if local:
        candidates.append(str(Path(local) / "River Pilot" / "river-pilot.exe"))
    candidates.append(str(Path.home() / ".local" / "bin" / "river-pilot"))
    for candidate in candidates:
        path = Path(candidate)
        if path.is_file():
            return str(path)
    return None


class RiverPilotNotFound(RuntimeError):
    pass


# --------------------------------------------------------------------------- #
# API Python
# --------------------------------------------------------------------------- #

@dataclass
class CLIResult:
    """Hasil satu pemanggilan river-pilot."""

    code: int
    payload: Any
    stdout: str
    stderr: str

    @property
    def ok(self) -> bool:
        return self.code == EXIT_OK


class RiverPilot:
    """Klien tipis di atas `river-pilot cli ... --json` + beberapa perintah daemon.

    Semua metode mengembalikan :class:`CLIResult`; ``payload`` berisi JSON yang
    sudah diurai (atau ``None`` bila keluarannya bukan JSON).
    """

    def __init__(self, exe: str | None = None, cfg: dict[str, Any] | None = None):
        self.cfg = cfg if cfg is not None else load_config()
        self.exe = exe or find_exe(self.cfg)
        if not self.exe:
            raise RiverPilotNotFound(
                "river-pilot.exe tidak ditemukan. Pasang River Pilot atau set "
                "RP_EXE / kunci 'exe' di config."
            )

    # -- inti -------------------------------------------------------------- #
    def run(self, argv: Sequence[str], timeout: float | None = None) -> CLIResult:
        """Jalankan ``river-pilot <argv...>`` dan urai JSON keluarannya."""
        cmd = [self.exe, *argv]
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                stdin=subprocess.DEVNULL,
                timeout=timeout,
            )
        except subprocess.TimeoutExpired:
            return CLIResult(EXIT_STILL_RUNNING, None, "", f"tidak selesai dalam {timeout} dtk")
        except OSError as exc:
            return CLIResult(EXIT_UNREACHABLE, None, "", str(exc))
        payload: Any = None
        if proc.stdout.strip():
            try:
                payload = json.loads(proc.stdout)
            except json.JSONDecodeError:
                payload = None
        return CLIResult(proc.returncode, payload, proc.stdout, proc.stderr)

    def cli(self, *args: str, timeout: float | None = None, json_mode: bool = True) -> CLIResult:
        argv = ["cli", *args]
        if json_mode and "--json" not in argv:
            argv.append("--json")
        return self.run(argv, timeout=timeout)

    # -- perintah ---------------------------------------------------------- #
    def daemon_status(self) -> CLIResult:
        return self.run(["daemon", "status"], timeout=20)

    def chief_latest(self) -> CLIResult:
        return self.cli("chief", timeout=60)

    def chief_say(
        self,
        message: str,
        *,
        wait: bool = True,
        timeout: int = 600,
        thread: str | None = None,
    ) -> CLIResult:
        args: list[str] = ["chief", message]
        if thread:
            args += ["--thread", thread]
        if wait:
            args += ["--wait", "--timeout", str(int(timeout))]
        return self.cli(*args, timeout=(timeout + 30) if wait else 90)

    def threads(
        self,
        *,
        warp: str | None = None,
        placement: str | None = None,
        status: str | None = None,
        unread: bool = False,
        needs_human: bool = False,
    ) -> CLIResult:
        args: list[str] = ["thread", "list"]
        if warp:
            args += ["--warp", warp]
        if placement:
            args += ["--placement", placement]
        if status:
            args += ["--status", status]
        if unread:
            args.append("--unread")
        if needs_human:
            args.append("--needs-human")
        return self.cli(*args, timeout=30)

    def thread_show(self, thread: str, messages: int | None = None) -> CLIResult:
        args = ["thread", "show", thread]
        if messages is not None:
            args += ["--messages", str(int(messages))]
        return self.cli(*args, timeout=30)

    def needs(self) -> CLIResult:
        return self.cli("needs", timeout=30)

    def warps(self) -> CLIResult:
        return self.cli("warps", timeout=30)

    def board(self) -> CLIResult:
        return self.cli("board", timeout=30)


# --------------------------------------------------------------------------- #
# Ekstraksi & render (fungsi murni agar mudah diuji)
# --------------------------------------------------------------------------- #

def extract_reply(payload: Any) -> str | None:
    """Ambil teks balasan dari JSON `chief --wait` dalam berbagai bentuk."""
    if isinstance(payload, str):
        return payload
    if not isinstance(payload, dict):
        return None
    for key in ("reply", "response", "answer", "text", "message", "content"):
        value = payload.get(key)
        text = _text_from(value)
        if text:
            return text
    messages = payload.get("messages")
    if isinstance(messages, list):
        for item in reversed(messages):
            if isinstance(item, dict) and item.get("kind") == "assistant":
                text = item.get("text")
                if isinstance(text, str) and text.strip():
                    return text
    return None


def _text_from(value: Any) -> str | None:
    if isinstance(value, str):
        return value if value.strip() else None
    if isinstance(value, dict):
        for key in ("text", "content", "message", "reply"):
            inner = value.get(key)
            if isinstance(inner, str) and inner.strip():
                return inner
    return None


def extract_messages(payload: Any) -> list[dict]:
    """Daftar pesan yang layak tampil dari JSON `chief`."""
    if not isinstance(payload, dict):
        return []
    raw = payload.get("messages")
    if not isinstance(raw, list):
        return []
    out: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        text = item.get("text")
        if not isinstance(text, str) or not text.strip():
            continue
        out.append(item)
    return out


def need_lines(item: Any) -> list[str]:
    """Teks deskriptif untuk satu item Needs you, apa pun bentuk JSON-nya."""
    if not isinstance(item, dict):
        return [f"  {item}"]
    kind = str(pick(item, "kind", "type") or "item")
    topic = as_text(pick(item, "question", "title", "prompt"))
    blocked = as_text(pick(item, "blockedOn", "blocked_on"))
    options = pick(item, "options")
    options_text = " · ".join(as_text(o) for o in options) if isinstance(options, list) else ""
    recommendation = as_text(pick(item, "recommendation", "recommendations"))
    priority = as_text(pick(item, "priority"))
    thread_id = as_text(pick(item, "threadId", "threadId_", "thread"))
    item_id = as_text(pick(item, "id", "needId"))

    lines = [f"  [{kind}]" + (f" {topic}" if topic else "")]
    if topic:
        lines.append(f"      pertanyaan : {topic}")
    if blocked:
        lines.append(f"      perlu      : {blocked}")
    if options_text:
        lines.append(f"      pilihan    : {options_text}")
    if recommendation:
        lines.append(f"      saran      : {recommendation}")
    extras = []
    if priority:
        extras.append(f"prioritas {priority}")
    if thread_id:
        extras.append(f"thread {thread_id}")
    if item_id:
        extras.append(f"id {item_id}")
    if extras:
        lines.append("      " + " · ".join(extras))
    return lines


def render_table(headers: Sequence[str], rows: Sequence[Sequence[Any]], ink: Ink, gap: str = "  ") -> str:
    if not rows:
        return ""
    ncols = len(headers)
    widths = [display_width(headers[i]) for i in range(ncols)]
    for row in rows:
        for i in range(ncols):
            cell = str(row[i]) if i < len(row) else ""
            widths[i] = max(widths[i], display_width(cell))

    def pad(cell: str, width: int) -> str:
        return cell + " " * max(0, width - display_width(cell))

    head = gap.join(ink.paint(pad(str(headers[i]).upper(), widths[i]), "dim", "bold") for i in range(ncols))
    rule = gap.join(ink.paint("─" * widths[i], "dim") for i in range(ncols))
    lines = [head, rule]
    for row in rows:
        cells = (pad(str(row[i]) if i < len(row) else "", widths[i]) for i in range(ncols))
        lines.append(gap.join(cells).rstrip())
    return "\n".join(lines)


def warp_name_map(warps: Any) -> dict[str, str]:
    mapping: dict[str, str] = {}
    if isinstance(warps, list):
        for w in warps:
            if isinstance(w, dict) and w.get("id"):
                mapping[str(w["id"])] = str(w.get("name") or "?")
    return mapping


def render_threads(threads: Any, warp_names: dict[str, str], ink: Ink, now: datetime | None = None) -> str:
    if not isinstance(threads, list):
        return ""
    rows = []
    for t in threads:
        if not isinstance(t, dict):
            continue
        status = str(t.get("status") or "?")
        icon = STATUS_ICONS.get(status, "◆")
        style = STATUS_STYLES.get(status, ())
        badge = ink.paint(f"{icon} {status}", *style) if style else f"{icon} {status}"
        title = clip(str(t.get("title") or "(tanpa judul)"), 34)
        if t.get("unread"):
            title = ink.paint(title + " •", "bold", "yellow")
        warp = warp_names.get(str(t.get("warp") or ""), "—")
        placement = str(t.get("placement") or "—")
        short_id = str(t.get("id") or "")[:8]
        last = t.get("lastMessage") if isinstance(t.get("lastMessage"), dict) else {}
        when = fmt_relative((last or {}).get("at") or t.get("lastUsedAt"), now)
        rows.append([badge, title, warp, placement, short_id, when])
    return render_table(["Status", "Judul", "Warp", "Place", "ID", "Terakhir"], rows, ink)


def render_warps(warps: Any, ink: Ink) -> str:
    if not isinstance(warps, list) or not warps:
        return "Belum ada warp."
    rows = []
    for w in warps:
        if not isinstance(w, dict):
            continue
        counts = w.get("counts") if isinstance(w.get("counts"), dict) else {}
        rows.append(
            [
                str(w.get("name") or "?"),
                str(w.get("id") or "")[:8],
                str(counts.get("running", 0)),
                str(counts.get("waiting", 0)),
                str(counts.get("idle", 0)),
                str(counts.get("failed", 0)),
            ]
        )
    return render_table(["Warp", "ID", "Jalan", "Tunggu", "Idle", "Gagal"], rows, ink)


def render_needs(needs: Any, ink: Ink) -> str:
    if not isinstance(needs, list) or not needs:
        return ink.paint("✓ Tidak ada yang menunggu Anda di Needs you.", "green")
    blocks = []
    for index, item in enumerate(needs, start=1):
        lines = need_lines(item)
        lines[0] = f"{index}. " + lines[0].lstrip()
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def render_chief(payload: Any, warps: Any, ink: Ink, limit: int = 3, now: datetime | None = None) -> str:
    if not isinstance(payload, dict) or not isinstance(payload.get("thread"), dict):
        return ""
    thread = payload["thread"]
    warp_names = warp_name_map(warps)
    title = str(thread.get("title") or "Chief of Staff")
    status = str(thread.get("status") or "?")
    icon = STATUS_ICONS.get(status, "◆")
    style = STATUS_STYLES.get(status, ())
    badge = ink.paint(f"{icon} {status}", *style) if style else f"{icon} {status}"
    model = str(thread.get("model") or "-")
    model_short = model.split("/")[-1]
    effort = thread.get("effort")
    if effort:
        model_short += f" ({effort})"

    lines = [ink.paint(title, "bold", "cyan") + "  " + ink.paint(str(thread.get("id") or ""), "dim")]
    facts = [badge]
    warp = warp_names.get(str(thread.get("warp") or ""))
    if warp:
        facts.append(f"warp {warp}")
    if thread.get("hostName"):
        facts.append(f"host {thread['hostName']}")
    facts.append(f"model {model_short}")
    lines.append("  " + " · ".join(facts))
    meta = []
    if thread.get("persistent"):
        tick = fmt_time(thread.get("nextTickAt"), now)
        meta.append(f"persistent (tick berikutnya {tick})")
    if thread.get("placement"):
        meta.append(f"placement {thread['placement']}")
    if thread.get("cwd"):
        meta.append(f"cwd {thread['cwd']}")
    if meta:
        lines.append("  " + ink.paint(" · ".join(meta), "dim"))

    messages = extract_messages(payload)
    if limit > 0 and messages:
        messages = messages[-int(limit) :]
        lines.append("")
        lines.append(ink.paint(f"Pesan terakhir ({len(messages)})", "bold"))
        for msg in messages:
            kind = str(msg.get("kind") or "?")
            who = {"user": "Anda", "assistant": "Asisten"}.get(kind, kind)
            when = fmt_time(msg.get("at"), now)
            color = "yellow" if kind == "user" else "cyan"
            lines.append(ink.paint(f"[{when}] {who}", color, "bold"))
            for raw_line in str(msg.get("text") or "").rstrip().splitlines():
                lines.append("  " + raw_line)
            lines.append("")
        if lines and lines[-1] == "":
            lines.pop()
    return "\n".join(lines)


def _board_entry(board: Any) -> dict:
    if isinstance(board, list) and board and isinstance(board[0], dict):
        return board[0]
    if isinstance(board, dict):
        return board
    return {}


def _summary_lines(entry: dict, ink: Ink) -> list[str]:
    stats = entry.get("stats") if isinstance(entry.get("stats"), dict) else {}
    threads = stats.get("threads") if isinstance(stats.get("threads"), dict) else {}
    running = threads.get("running", 0)
    waiting = threads.get("waiting", 0)
    idle = threads.get("idle", 0)
    failed = threads.get("failed", 0)
    parts = [
        ink.paint(f"● {running}", "cyan", "bold"),
        ink.paint(f"◔ {waiting}", "magenta", "bold") if waiting else ink.paint(f"◔ {waiting}", "dim"),
        ink.paint(f"○ {idle}", "gray"),
        ink.paint(f"✕ {failed}", "red", "bold") if failed else ink.paint(f"✕ {failed}", "dim"),
    ]
    lines = [f"{'Thread':<10}" + "  ".join(parts) + ink.paint("   (jalan · tunggu · idle · gagal)", "dim")]
    lines.append(f"{'Warp':<10}{stats.get('warpsActive', 0)} aktif")
    pending = stats.get("questionsPending", 0)
    pending_text = ink.paint(f"{pending} menunggu keputusan", "yellow", "bold") if pending else f"{pending} menunggu keputusan"
    lines.append(f"{'Needs you':<10}{pending_text}")
    prs = entry.get("prs") if isinstance(entry.get("prs"), dict) else {}
    pr_parts = [f"{prs.get('open', 0)} terbuka", f"{prs.get('green', 0)} hijau", f"{prs.get('awaitingApproval', 0)} menunggu persetujuan"]
    if prs.get("rateLimited"):
        pr_parts.append(f"{prs['rateLimited']} kena limit")
    lines.append(f"{'PR':<10}" + " · ".join(pr_parts))
    lines.append(
        f"{'Hari ini':<10}worker {stats.get('workersSpawnedToday', 0)} · PR merged {stats.get('prsMergedToday', 0)}"
    )
    return lines


def render_status(daemon: Any, board: Any, ink: Ink) -> str:
    if not isinstance(daemon, dict) or not daemon:
        return ""
    lines = []
    title = ink.paint("River Pilot", "bold")
    name = daemon.get("name") or "?"
    version = daemon.get("version") or ""
    lines.append(f"{title}  ·  {name}" + (f"  ·  {version}" if version else ""))
    running = bool(daemon.get("running"))
    mark = ink.paint("● berjalan", "green", "bold") if running else ink.paint("○ berhenti", "red", "bold")
    extras = []
    if daemon.get("pid"):
        extras.append(f"pid {daemon['pid']}")
    if daemon.get("uptimeSecs") is not None:
        extras.append(f"uptime {fmt_duration(daemon['uptimeSecs'])}")
    lines.append(f"{'Daemon':<10}{mark}" + (ink.paint("  ·  " + " · ".join(extras), "dim") if extras else ""))
    lines += _summary_lines(_board_entry(board), ink)
    return "\n".join(lines)


def render_board(entries: Any, ink: Ink, event_count: int = 8, now: datetime | None = None) -> str:
    if not isinstance(entries, list):
        return ""
    blocks: list[str] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        activity = entry.get("activity") if isinstance(entry.get("activity"), dict) else {}
        host = str(activity.get("host") or "host")
        lines = [ink.paint("Papan Status", "bold") + "  " + ink.paint(host, "dim")]
        lines += _summary_lines(entry, ink)
        events = activity.get("events") if isinstance(activity.get("events"), list) else []
        if events and event_count > 0:
            lines.append("")
            lines.append(ink.paint("Aktivitas terbaru", "bold"))
            rows = []
            for ev in events[:event_count]:
                if not isinstance(ev, dict):
                    continue
                when = fmt_time(ev.get("at"), now)
                kind = str(ev.get("kind") or "?")
                actor = ev.get("actorThread") if isinstance(ev.get("actorThread"), dict) else {}
                who = str(actor.get("title") or actor.get("label") or "—")
                excerpt = ""
                source = ev.get("sourceText")
                if isinstance(source, str) and source.strip():
                    excerpt = clip(" ".join(source.split()), 60)
                if not excerpt:
                    candidates: list[str] = []
                    for part in ev.get("parts") or []:
                        if isinstance(part, dict):
                            value = part.get("text") or part.get("label")
                            if isinstance(value, str) and value.strip():
                                candidates.append(value.strip())
                    if candidates:
                        excerpt = clip(" ".join(max(candidates, key=len).split()), 60)
                rows.append([ink.paint(when, "dim"), kind, who, excerpt])
            if rows:
                lines.append(render_table(["Waktu", "Jenis", "Thread", "Ringkasan"], rows, ink))
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


# --------------------------------------------------------------------------- #
# Handler perintah CLI
# --------------------------------------------------------------------------- #

def _err(ink: Ink, text: str) -> None:
    print(ink.paint("rp: " + text, "red"), file=sys.stderr)


def _emit(ink: Ink, title: str, when: datetime | None = None) -> None:
    stamp = (when or datetime.now()).strftime("%H:%M")
    print(ink.paint(f"{title} · {stamp}", "bold", "cyan"))
    print(ink.paint("─" * 48, "dim"))


def _dump_json(payload: Any, fallback: str) -> None:
    if payload is None:
        print(fallback.rstrip())
    else:
        print(json.dumps(payload, ensure_ascii=False, indent=2))


def _friendly_error(res: CLIResult, ink: Ink) -> int:
    message = (res.stderr or res.stdout or "").strip()
    if res.code == EXIT_UNREACHABLE:
        _err(ink, "River Pilot tidak dapat dihubungi, daemon tidak berjalan, atau executable tidak bisa dijalankan.")
        _err(ink, "Coba: river-pilot daemon status  ·  river-pilot daemon start")
    elif res.code == EXIT_REFUSED:
        _err(ink, "River Pilot menolak permintaan ini.")
    else:
        _err(ink, f"river-pilot keluar dengan kode {res.code}.")
    if message:
        print(ink.paint(message, "dim"), file=sys.stderr)
    return res.code


def cmd_say(api: RiverPilot, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    message = args.message
    if message in (None, "-"):
        message = sys.stdin.read().strip()
    if not message:
        _err(ink, 'pesan kosong. Contoh: rp say "halo"')
        return EXIT_USAGE
    timeout = int(args.timeout or cfg.get("timeout_secs") or 600)
    wait = not args.no_wait
    res = api.chief_say(message, wait=wait, timeout=timeout, thread=args.thread)
    if args.json:
        _dump_json(res.payload, res.stdout)
        return res.code
    if res.code == EXIT_OK:
        reply = extract_reply(res.payload)
        reply_text = reply if reply is not None else res.stdout.strip()
        _emit(ink, "Chief of Staff")
        print(reply_text if reply_text else ink.paint("(tidak ada balasan)", "dim"))
        return EXIT_OK
    if res.code == EXIT_STILL_RUNNING:
        _err(ink, f"masih berjalan setelah {timeout} dtk.")
        print("Lanjutkan dengan: river-pilot cli thread wait <thread> <request> --json --timeout 1800", file=sys.stderr)
        return EXIT_STILL_RUNNING
    if res.code == EXIT_NEEDS_YOU:
        print(ink.paint("⚠  Thread menunggu keputusan Anda:", "yellow", "bold"))
        payload = res.payload if isinstance(res.payload, dict) else {}
        for key in ("question", "approval"):
            item = payload.get(key)
            if isinstance(item, (dict, list)):
                items = item if isinstance(item, list) else [item]
                for entry in items:
                    print("\n".join(need_lines(entry)))
        print(ink.paint("Lihat: rp needs", "dim"))
        return EXIT_NEEDS_YOU
    return _friendly_error(res, ink)


def cmd_last(api: RiverPilot, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    res = api.chief_latest()
    if args.json:
        _dump_json(res.payload, res.stdout)
        return res.code
    if res.code != EXIT_OK:
        return _friendly_error(res, ink)
    warps = api.warps().payload
    limit = int(args.count if args.count is not None else cfg.get("last_messages") or 3)
    text = render_chief(res.payload, warps, ink, limit=limit)
    print(text if text else res.stdout.rstrip())
    return EXIT_OK


def cmd_threads(api: RiverPilot, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    res = api.threads(
        warp=args.warp,
        placement=args.placement,
        status=args.status,
        unread=args.unread,
        needs_human=args.needs_human,
    )
    if args.json:
        _dump_json(res.payload, res.stdout)
        return res.code
    if res.code != EXIT_OK:
        return _friendly_error(res, ink)
    warps = {} if args.no_warp_names else (api.warps().payload or [])
    text = render_threads(res.payload, warp_name_map(warps), ink)
    print(text if text else "Tidak ada thread yang cocok dengan filter.")
    return EXIT_OK


def cmd_needs(api: RiverPilot, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    res = api.needs()
    if args.json:
        _dump_json(res.payload, res.stdout)
        return res.code
    if res.code != EXIT_OK:
        return _friendly_error(res, ink)
    print(render_needs(res.payload, ink))
    return EXIT_OK


def cmd_warps(api: RiverPilot, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    res = api.warps()
    if args.json:
        _dump_json(res.payload, res.stdout)
        return res.code
    if res.code != EXIT_OK:
        return _friendly_error(res, ink)
    print(render_warps(res.payload, ink))
    return EXIT_OK


def cmd_status(api: RiverPilot, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    daemon = api.daemon_status()
    if args.json:
        _dump_json(daemon.payload, daemon.stdout)
        return daemon.code
    if daemon.code != EXIT_OK or not isinstance(daemon.payload, dict):
        _err(ink, "daemon River Pilot tidak berjalan atau tidak menjawab.")
        if daemon.stderr.strip():
            print(ink.paint(daemon.stderr.strip(), "dim"), file=sys.stderr)
        return daemon.code if daemon.code != EXIT_OK else EXIT_UNREACHABLE
    board = api.board()
    print(render_status(daemon.payload, board.payload, ink))
    return board.code if board.code != EXIT_OK else EXIT_OK


def cmd_board(api: RiverPilot, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    res = api.board()
    if args.json:
        _dump_json(res.payload, res.stdout)
        return res.code
    if res.code != EXIT_OK:
        return _friendly_error(res, ink)
    events = int(args.events if args.events is not None else cfg.get("event_count") or 8)
    print(render_board(res.payload, ink, event_count=events))
    return EXIT_OK


def cmd_doctor(api: RiverPilot, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    problems = 0

    def check(label: str, ok: bool, detail: str) -> None:
        nonlocal problems
        mark = ink.paint("✓", "green", "bold") if ok else ink.paint("✗", "red", "bold")
        print(f"{mark} {label:<22}{detail}")
        if not ok:
            problems += 1

    check("executable", bool(api.exe), api.exe or "tidak ditemukan")
    check("config", True, str(config_path()) + (" (ada)" if config_path().exists() else " (bawaan)"))
    daemon = api.daemon_status()
    running = daemon.code == EXIT_OK and isinstance(daemon.payload, dict) and bool(daemon.payload.get("running"))
    detail = ""
    if running:
        d = daemon.payload
        detail = f"running · pid {d.get('pid')} · {d.get('name')} · {d.get('version')}"
    else:
        detail = (daemon.stderr or "tidak menjawab").strip()
    check("daemon", running, detail)

    board = api.board()
    check("cli → daemon", board.code == EXIT_OK, f"board kode {board.code}" if board.code != EXIT_OK else "terhubung")
    chief = api.chief_latest()
    chief_thread = chief.payload.get("thread") if isinstance(chief.payload, dict) else None
    if chief.code == EXIT_OK and isinstance(chief_thread, dict):
        check("Chief of Staff", True, f"{chief_thread.get('title')} · {chief_thread.get('status')} · {str(chief_thread.get('id'))[:8]}")
    else:
        check("Chief of Staff", False, "tidak ditemukan thread yang mengatasnamakan Anda")
    return EXIT_OK if problems == 0 else EXIT_FAIL


def cmd_config(api: RiverPilot | None, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    path = config_path()
    action = args.config_action or "show"
    if action == "path":
        print(path)
        return EXIT_OK
    if action == "init":
        existed = path.exists()
        save_default_config(force=args.force)
        print(ink.paint("✓ " + ("ditulis ulang: " if existed and args.force else "ditulis: " if not existed else "sudah ada: "), "green") + str(path))
        return EXIT_OK
    print(ink.paint(str(path), "bold", "cyan"))
    print(json.dumps(cfg, ensure_ascii=False, indent=2))
    if not path.exists():
        print(ink.paint("(belum ada berkas; jalankan `rp config init` untuk membuatnya)", "dim"))
    return EXIT_OK


def cmd_raw(api: RiverPilot, args: argparse.Namespace, ink: Ink, cfg: dict[str, Any]) -> int:
    res = api.run(["cli", *args.raw_args], timeout=None)
    if res.stdout:
        sys.stdout.write(res.stdout)
        if not res.stdout.endswith("\n"):
            sys.stdout.write("\n")
    if res.stderr:
        sys.stderr.write(res.stderr)
        if not res.stderr.endswith("\n"):
            sys.stderr.write("\n")
    return res.code


# --------------------------------------------------------------------------- #
# Parser argumen
# --------------------------------------------------------------------------- #

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="rp",
        description="Antarmuka profesional untuk River Pilot CLI (bungkus `river-pilot cli --json`).",
        epilog="Contoh: rp say \"halo\"  ·  rp threads --warp Staff  ·  rp needs",
    )
    parser.add_argument("--version", action="version", version=f"rp {__version__}")
    parser.add_argument("--json", action="store_true", help="keluarkan JSON mentah")
    parser.add_argument("--no-color", action="store_true", help="matikan warna")
    parser.add_argument("--exe", help="path river-pilot.exe (menimpa konfigurasi)")
    parser.add_argument("--config", dest="config_file", help="pakai berkas konfigurasi lain")

    sub = parser.add_subparsers(dest="command", metavar="<perintah>")

    def common(p: argparse.ArgumentParser) -> argparse.ArgumentParser:
        """Izinkan --json/--no-color juga ditulis setelah nama perintah."""
        p.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help="keluarkan JSON mentah")
        p.add_argument("--no-color", action="store_true", default=argparse.SUPPRESS, help="matikan warna")
        return p

    p_say = common(sub.add_parser("say", help="kirim pesan ke Chief of Staff lalu cetak balasannya"))
    p_say.add_argument("message", nargs="?", help='isi pesan; "-" atau kosong = baca stdin')
    p_say.add_argument("--no-wait", action="store_true", help="jangan tunggu balasan")
    p_say.add_argument("--timeout", type=int, help="batas tunggu dalam detik (bawaan 600)")
    p_say.add_argument("--thread", help="thread yang bertindak atas nama Anda, bila ada beberapa")
    p_say.set_defaults(handler=cmd_say)

    p_last = common(sub.add_parser("last", aliases=["chief"], help="tampilkan pesan terakhir Chief of Staff"))
    p_last.add_argument("-n", "--count", type=int, help="jumlah pesan (bawaan dari config)")
    p_last.set_defaults(handler=cmd_last)

    p_threads = common(sub.add_parser("threads", aliases=["ls"], help="daftar thread"))
    p_threads.add_argument("--warp", help="filter warp (nama atau id)")
    p_threads.add_argument("--placement", choices=["active", "backlog", "retired"], help="filter placement")
    p_threads.add_argument("--status", help="filter status (running, idle, waiting, failed, ...)")
    p_threads.add_argument("--unread", action="store_true", help="hanya yang belum dibaca")
    p_threads.add_argument("--needs-human", action="store_true", help="hanya yang butuh Anda")
    p_threads.add_argument("--no-warp-names", action="store_true", help="jangan panggil `warps` untuk nama warp")
    p_threads.set_defaults(handler=cmd_threads)

    p_needs = common(sub.add_parser("needs", help="daftar yang menunggu Anda di Needs you"))
    p_needs.set_defaults(handler=cmd_needs)

    p_warps = common(sub.add_parser("warps", help="daftar warp dan jumlah thread-nya"))
    p_warps.set_defaults(handler=cmd_warps)

    p_status = common(sub.add_parser("status", help="ringkasan daemon + papan"))
    p_status.set_defaults(handler=cmd_status)

    p_board = common(sub.add_parser("board", help="papan lengkap dengan aktivitas terbaru"))
    p_board.add_argument("--events", type=int, help="jumlah aktivitas terbaru (bawaan 8)")
    p_board.set_defaults(handler=cmd_board)

    p_doctor = common(sub.add_parser("doctor", help="periksa exe, daemon, dan koneksi"))
    p_doctor.set_defaults(handler=cmd_doctor)

    p_config = common(sub.add_parser("config", help="lihat/tulis konfigurasi rp"))
    p_config.add_argument("config_action", nargs="?", choices=["show", "init", "path"], help="aksi (bawaan: show)")
    p_config.add_argument("--force", action="store_true", help="timpa berkas saat `init`")
    p_config.set_defaults(handler=cmd_config)

    p_raw = sub.add_parser("raw", help="teruskan argumen langsung ke `river-pilot cli`")
    p_raw.add_argument("raw_args", nargs=argparse.REMAINDER)
    p_raw.set_defaults(handler=cmd_raw)

    return parser


def _use_color(args: argparse.Namespace, cfg: dict[str, Any]) -> bool:
    if args.no_color:
        return False
    mode = str(cfg.get("color") or "auto").lower()
    if mode == "never":
        return False
    if mode == "always":
        return True
    if os.environ.get("NO_COLOR") is not None:
        return False
    return sys.stdout.isatty()


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
        except Exception:
            pass

    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "handler", None):
        parser.print_help()
        return EXIT_USAGE

    if args.config_file:
        os.environ["RP_CONFIG"] = args.config_file
    cfg = load_config()
    color = _use_color(args, cfg)
    if color:
        enable_ansi()
    ink = Ink(color)

    try:
        api = RiverPilot(exe=args.exe or None, cfg=cfg)
    except RiverPilotNotFound as exc:
        if args.command == "config":
            return int(args.handler(None, args, ink, cfg))  # type: ignore[arg-type]
        _err(ink, str(exc))
        return EXIT_UNREACHABLE

    try:
        return int(args.handler(api, args, ink, cfg))
    except KeyboardInterrupt:
        _err(ink, "dibatalkan")
        return 130
    except BrokenPipeError:  # pragma: no cover
        return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
