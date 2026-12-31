"""Uji unit untuk rp.py (tanpa memanggil River Pilot sungguhan).

Jalankan:  python -m unittest discover -s tests -v
atau:      python -m pytest tests -q   (bila pytest terpasang)
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import rp  # noqa: E402
from rp import CLIResult, Ink, RiverPilot  # noqa: E402

PLAIN = Ink(False)
COLOR = Ink(True)


class StubRiverPilot(RiverPilot):
    """Menangkap argv tanpa menjalankan proses."""

    def __init__(self, result: CLIResult | None = None):
        self.cfg = {}
        self.exe = "river-pilot-stub"
        self.calls: list[tuple[tuple[str, ...], float | None]] = []
        self.result = result or CLIResult(0, {}, "", "")

    def _run_override(self, argv, timeout):
        pass

    def run(self, argv, timeout=None):  # type: ignore[override]
        self.calls.append((tuple(argv), timeout))
        return self.result

    def cli(self, *args, timeout=None, json_mode=True):  # type: ignore[override]
        argv = ["cli", *args]
        if json_mode and "--json" not in argv:
            argv.append("--json")
        return self.run(argv, timeout=timeout)


class PureFunctionsTest(unittest.TestCase):
    def test_strip_ansi(self):
        self.assertEqual(rp.strip_ansi(COLOR.paint("halo", "bold", "cyan")), "halo")
        self.assertEqual(rp.display_width(COLOR.paint("abc", "red")), 3)

    def test_clip(self):
        self.assertEqual(rp.clip("abcdef", 4), "abc…")
        self.assertEqual(rp.clip("abc", 10), "abc")

    def test_fmt_duration(self):
        self.assertEqual(rp.fmt_duration(0), "0 dtk")
        self.assertEqual(rp.fmt_duration(45), "45 dtk")
        self.assertEqual(rp.fmt_duration(60), "1 mnt")
        self.assertEqual(rp.fmt_duration(3600), "1 j")
        self.assertEqual(rp.fmt_duration(3725), "1 j 2 mnt")
        self.assertEqual(rp.fmt_duration(90000), "1 hr 1 j")
        self.assertEqual(rp.fmt_duration("x"), "-")

    def test_fmt_relative(self):
        now = datetime(2026, 12, 31, 3, 0, 0, tzinfo=timezone.utc)
        self.assertEqual(rp.fmt_relative((now - timedelta(seconds=10)).isoformat().replace("+00:00", "Z"), now), "baru saja")
        self.assertEqual(rp.fmt_relative((now - timedelta(minutes=5)).isoformat().replace("+00:00", "Z"), now), "5 mnt lalu")
        self.assertEqual(rp.fmt_relative((now - timedelta(hours=2)).isoformat().replace("+00:00", "Z"), now), "2 j lalu")
        self.assertEqual(rp.fmt_relative((now - timedelta(days=2)).isoformat().replace("+00:00", "Z"), now), "2 h lalu")
        self.assertEqual(rp.fmt_relative(None, now), "-")

    def test_extract_reply_shapes(self):
        self.assertEqual(rp.extract_reply({"reply": "halo"}), "halo")
        self.assertEqual(rp.extract_reply({"reply": {"text": "halo"}}), "halo")
        self.assertEqual(rp.extract_reply({"text": "halo"}), "halo")
        self.assertEqual(rp.extract_reply("halo"), "halo")
        self.assertEqual(
            rp.extract_reply({"messages": [{"kind": "assistant", "text": "x"}, {"kind": "assistant", "text": "jawaban"}]}),
            "jawaban",
        )
        self.assertIsNone(rp.extract_reply({}))
        self.assertIsNone(rp.extract_reply(None))

    def test_extract_messages_skips_empty(self):
        payload = {
            "messages": [
                {"kind": "assistant", "text": ""},
                {"kind": "user", "text": "halo"},
                {"kind": "assistant", "text": "hai"},
                {"kind": "assistant"},
                "bukan dict",
            ]
        }
        out = rp.extract_messages(payload)
        self.assertEqual([m["text"] for m in out], ["halo", "hai"])
        self.assertEqual(rp.extract_messages(None), [])


class RenderTest(unittest.TestCase):
    def test_render_table_plain(self):
        text = rp.render_table(["A", "BB"], [["1", "dua"], ["tiga", "4"]], PLAIN)
        lines = text.splitlines()
        self.assertEqual(len(lines), 4)
        self.assertTrue(lines[0].startswith("A"))
        self.assertIn("BB", lines[0])
        self.assertIn("─", lines[1])
        self.assertIn("tiga", lines[3])

    def test_render_table_colored_widths_align(self):
        rows = [[COLOR.paint("● running", "cyan", "bold"), "Chief of Staff"], [COLOR.paint("○ idle", "gray"), "Lain"]]
        text = rp.render_table(["Status", "Judul"], rows, COLOR)
        plain = [rp.strip_ansi(line) for line in text.splitlines()]
        # Posisi kolom Judul sejajar di semua baris.
        col = plain[0].index("JUDUL")
        self.assertEqual(plain[2].index("Chief"), col)
        self.assertEqual(plain[3].index("Lain"), col)

    def test_render_threads(self):
        threads = [
            {
                "id": "e3863cc5-1dc6-4d4f-a0bb-890f1cc48bfb",
                "title": "Chief of Staff",
                "warp": "w1",
                "placement": "active",
                "status": "running",
                "unread": False,
                "lastUsedAt": "2026-12-31T03:26:00Z",
                "lastMessage": {"at": "2026-12-31T03:26:00Z", "kind": "user", "excerpt": "halo"},
            },
            {
                "id": "d1aa012c-e110-4a11-86d4-ef02261ea66a",
                "title": "Memahami Project Sismart yang Judulnya Kepanjangan Sekali",
                "warp": "w1",
                "placement": "active",
                "status": "idle",
                "unread": True,
            },
        ]
        text = rp.strip_ansi(rp.render_threads(threads, {"w1": "Staff"}, PLAIN))
        self.assertIn("● running", text)
        self.assertIn("○ idle", text)
        self.assertIn("Chief of Staff", text)
        self.assertIn("Staff", text)
        self.assertIn("e3863cc5", text)
        self.assertIn("d1aa012c", text)
        self.assertIn("•", text)  # penanda unread
        self.assertIn("…", text)  # judul panjang dipotong
        self.assertNotIn("w1", text)  # id warp diganti nama

    def test_render_threads_empty_and_none(self):
        self.assertEqual(rp.render_threads([], {}, PLAIN), "")
        self.assertEqual(rp.render_threads(None, {}, PLAIN), "")

    def test_render_warps(self):
        warps = [{"id": "d193268b-338e-4bca-85a9-4ee29c9e62c9", "name": "Staff", "counts": {"running": 1, "waiting": 0, "idle": 1, "failed": 0}}]
        text = rp.strip_ansi(rp.render_warps(warps, PLAIN))
        self.assertIn("Staff", text)
        self.assertIn("d193268b", text)
        self.assertEqual(rp.render_warps([], PLAIN), "Belum ada warp.")

    def test_render_needs_empty_and_items(self):
        self.assertIn("Tidak ada", rp.strip_ansi(rp.render_needs([], PLAIN)))
        needs = [
            {
                "kind": "question",
                "question": "Adopt these standing orders?",
                "blockedOn": "Pick Adopt",
                "options": ["Adopt", "Not now"],
                "recommendation": "Adopt",
                "priority": "p1",
                "threadId": "e3863cc5-1dc6-4d4f-a0bb-890f1cc48bfb",
                "id": "decision:abc",
            }
        ]
        text = rp.strip_ansi(rp.render_needs(needs, PLAIN))
        self.assertIn("1. [question] Adopt these standing orders?", text)
        self.assertIn("pilihan    : Adopt · Not now", text)
        self.assertIn("prioritas p1", text)
        self.assertIn("e3863cc5", text)

    def test_render_chief(self):
        payload = {
            "thread": {
                "id": "e3863cc5-1dc6-4d4f-a0bb-890f1cc48bfb",
                "title": "Chief of Staff",
                "status": "running",
                "warp": "w1",
                "hostName": "LAPTOP",
                "model": "river/deepseek-ai/DeepSeek-V4.1-Flash-1214",
                "effort": "high",
                "persistent": True,
                "nextTickAt": "2026-12-31T04:30:00Z",
                "placement": "active",
                "cwd": "C:\\Users\\HP\\River Pilot",
            },
            "messages": [
                {"kind": "user", "at": "2026-12-31T03:00:00Z", "text": "halo"},
                {"kind": "assistant", "at": "2026-12-31T03:00:05Z", "text": "Halo juga\nbaris dua"},
                {"kind": "assistant", "at": "2026-12-31T03:00:09Z", "text": ""},
            ],
        }
        text = rp.strip_ansi(rp.render_chief(payload, [{"id": "w1", "name": "Staff"}], PLAIN, limit=5))
        self.assertIn("Chief of Staff", text)
        self.assertIn("● running", text)
        self.assertIn("warp Staff", text)
        self.assertIn("DeepSeek-V4.1-Flash-1214 (high)", text)
        self.assertIn("persistent", text)
        self.assertIn("[", text)
        self.assertIn("Anda", text)
        self.assertIn("Asisten", text)
        self.assertIn("  Halo juga", text)
        self.assertIn("  baris dua", text)
        # limit memotong pesan lama
        limited = rp.strip_ansi(rp.render_chief(payload, [], PLAIN, limit=1))
        self.assertNotIn("Anda", limited)
        self.assertIn("Asisten", limited)
        self.assertEqual(rp.render_chief(None, [], PLAIN), "")

    def test_render_status_and_board(self):
        daemon = {"name": "LAPTOP", "version": "daemon abc", "pid": 42, "uptimeSecs": 3660, "running": True}
        board = [
            {
                "stats": {
                    "threads": {"running": 1, "waiting": 0, "idle": 3, "failed": 0},
                    "warpsActive": 1,
                    "questionsPending": 0,
                    "workersSpawnedToday": 0,
                    "prsMergedToday": 0,
                },
                "prs": {"open": 0, "green": 0, "awaitingApproval": 0, "rateLimited": 0},
                "activity": {
                    "host": "75c898cd",
                    "events": [
                        {
                            "at": "2026-12-31T03:25:15Z",
                            "kind": "reply",
                            "actorThread": {"title": "Chief of Staff"},
                            "sourceText": "Bisa. River Pilot punya CLI bawaan",
                            "parts": [{"kind": "text", "label": "replied", "title": "replied"}],
                        }
                    ],
                },
            }
        ]
        status = rp.strip_ansi(rp.render_status(daemon, board, PLAIN))
        self.assertIn("River Pilot", status)
        self.assertIn("● berjalan", status)
        self.assertIn("pid 42", status)
        self.assertIn("1 j", status)  # uptime 3660 dtk -> 1 j 1 mnt
        self.assertIn("● 1", status)
        self.assertIn("0 menunggu keputusan", status)

        board_text = rp.strip_ansi(rp.render_board(board, PLAIN, event_count=5))
        self.assertIn("Papan Status", board_text)
        self.assertIn("Aktivitas terbaru", board_text)
        self.assertIn("reply", board_text)
        self.assertIn("Chief of Staff", board_text)
        self.assertIn("Bisa. River Pilot", board_text)
        # event_count=0 menyembunyikan aktivitas
        self.assertNotIn("Aktivitas terbaru", rp.strip_ansi(rp.render_board(board, PLAIN, event_count=0)))
        self.assertEqual(rp.render_board(None, PLAIN), "")


class ConfigTest(unittest.TestCase):
    def test_find_exe_prefers_env(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "river-pilot.exe"
            fake.write_text("x")
            old = os.environ.get("RP_EXE")
            os.environ["RP_EXE"] = str(fake)
            try:
                self.assertEqual(rp.find_exe({"exe": "C:\\tidak\\ada.exe"}), str(fake))
            finally:
                if old is None:
                    os.environ.pop("RP_EXE", None)
                else:
                    os.environ["RP_EXE"] = old

    def test_find_exe_rejects_dirs(self):
        with tempfile.TemporaryDirectory() as tmp:
            old = os.environ.get("RP_EXE")
            os.environ["RP_EXE"] = tmp
            try:
                self.assertNotEqual(rp.find_exe({}), tmp)
            finally:
                if old is None:
                    os.environ.pop("RP_EXE", None)
                else:
                    os.environ["RP_EXE"] = old

    def test_config_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "sub" / "config.json"
            old = os.environ.get("RP_CONFIG")
            os.environ["RP_CONFIG"] = str(path)
            try:
                self.assertEqual(rp.config_path(), path)
                self.assertEqual(rp.load_config()["timeout_secs"], 600)
                written = rp.save_default_config()
                self.assertEqual(written, path)
                self.assertTrue(path.exists())
                data = json.loads(path.read_text(encoding="utf-8"))
                data["timeout_secs"] = 30
                data["tidak_dikenal"] = True
                path.write_text(json.dumps(data), encoding="utf-8")
                cfg = rp.load_config()
                self.assertEqual(cfg["timeout_secs"], 30)
                self.assertNotIn("tidak_dikenal", cfg)
            finally:
                if old is None:
                    os.environ.pop("RP_CONFIG", None)
                else:
                    os.environ["RP_CONFIG"] = old


class RiverPilotApiTest(unittest.TestCase):
    def test_chief_say_argv_wait_default(self):
        api = StubRiverPilot(CLIResult(0, {"reply": "halo"}, "", ""))
        res = api.chief_say("halo", timeout=120)
        self.assertEqual(res.code, 0)
        argv, timeout = api.calls[-1]
        self.assertEqual(argv[0], "cli")
        self.assertEqual(argv[:3], ("cli", "chief", "halo"))
        self.assertIn("--json", argv)
        self.assertIn("--wait", argv)
        self.assertIn("--timeout", argv)
        self.assertEqual(argv[argv.index("--timeout") + 1], "120")
        self.assertEqual(timeout, 150)

    def test_chief_say_no_wait_and_thread(self):
        api = StubRiverPilot()
        api.chief_say("x", wait=False, thread="abc")
        argv, timeout = api.calls[-1]
        self.assertNotIn("--wait", argv)
        self.assertIn("--thread", argv)
        self.assertEqual(argv[argv.index("--thread") + 1], "abc")
        self.assertEqual(timeout, 90)

    def test_threads_filters(self):
        api = StubRiverPilot(CLIResult(0, [], "", ""))
        api.threads(warp="Staff", placement="active", status="running", unread=True, needs_human=True)
        argv, timeout = api.calls[-1]
        self.assertEqual(argv[:3], ("cli", "thread", "list"))
        self.assertIn("--warp", argv)
        self.assertIn("--needs-human", argv)
        self.assertEqual(argv[-1], "--json")
        self.assertEqual(timeout, 30)

    def test_daemon_status_has_no_cli_prefix(self):
        api = StubRiverPilot(CLIResult(0, {"running": True}, "", ""))
        api.daemon_status()
        argv, _ = api.calls[-1]
        self.assertEqual(argv, ("daemon", "status"))


class HandlerTest(unittest.TestCase):
    def _capture(self, func, api, argv: list[str], ink: Ink = PLAIN) -> tuple[int, str, str]:
        import contextlib
        import io

        parser = rp.build_parser()
        args = parser.parse_args(argv)
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = func(api, args, ink, rp.DEFAULT_CONFIG)
        return code, out.getvalue(), err.getvalue()

    def test_cmd_say_success(self):
        api = StubRiverPilot(CLIResult(0, {"reply": "Halo, ada yang bisa dibantu?"}, "", ""))
        code, out, _ = self._capture(rp.cmd_say, api, ["say", "halo"])
        self.assertEqual(code, 0)
        self.assertIn("Chief of Staff", out)
        self.assertIn("Halo, ada yang bisa dibantu?", out)

    def test_cmd_say_still_running(self):
        api = StubRiverPilot(CLIResult(rp.EXIT_STILL_RUNNING, None, "", ""))
        code, _, err = self._capture(rp.cmd_say, api, ["say", "halo", "--timeout", "5"])
        self.assertEqual(code, rp.EXIT_STILL_RUNNING)
        self.assertIn("masih berjalan", err)

    def test_cmd_say_needs_you(self):
        api = StubRiverPilot(
            CLIResult(rp.EXIT_NEEDS_YOU, {"question": {"kind": "question", "question": "Lanjut?", "threadId": "e3863cc5"}}, "", "")
        )
        code, out, _ = self._capture(rp.cmd_say, api, ["say", "halo"])
        self.assertEqual(code, rp.EXIT_NEEDS_YOU)
        self.assertIn("Lanjut?", out)
        self.assertIn("rp needs", out)

    def test_cmd_say_unreachable(self):
        api = StubRiverPilot(CLIResult(rp.EXIT_UNREACHABLE, None, "", ""))
        code, _, err = self._capture(rp.cmd_say, api, ["say", "halo"])
        self.assertEqual(code, rp.EXIT_UNREACHABLE)
        self.assertIn("daemon", err)

    def test_cmd_say_empty_message(self):
        api = StubRiverPilot()
        code, _, err = self._capture(rp.cmd_say, api, ["say", ""])
        self.assertEqual(code, rp.EXIT_USAGE)
        self.assertIn("kosong", err)

    def test_cmd_say_json_passthrough(self):
        payload = {"threadId": "t1", "requestId": "r1", "reply": "ok"}
        api = StubRiverPilot(CLIResult(0, payload, "", ""))
        code, out, _ = self._capture(rp.cmd_say, api, ["say", "halo", "--json"])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out), payload)

    def test_cmd_needs_empty(self):
        api = StubRiverPilot(CLIResult(0, [], "", ""))
        code, out, _ = self._capture(rp.cmd_needs, api, ["needs"])
        self.assertEqual(code, 0)
        self.assertIn("Tidak ada", out)

    def test_cmd_doctor_all_good(self):
        class DoctorApi(StubRiverPilot):
            def daemon_status(self):
                return CLIResult(0, {"running": True, "pid": 7, "name": "LAPTOP", "version": "v1"}, "", "")

            def board(self):
                return CLIResult(0, [], "", "")

            def chief_latest(self):
                return CLIResult(0, {"thread": {"title": "Chief of Staff", "status": "running", "id": "e3863cc5"}}, "", "")

        code, out, _ = self._capture(rp.cmd_doctor, DoctorApi(), ["doctor"])
        self.assertEqual(code, 0)
        self.assertIn("✓ executable", out)
        self.assertIn("✓ daemon", out)
        self.assertIn("✓ Chief of Staff", out)
        self.assertIn("e3863cc5", out)

    def test_cmd_doctor_reports_problems(self):
        class BadApi(StubRiverPilot):
            def daemon_status(self):
                return CLIResult(rp.EXIT_UNREACHABLE, None, "", "daemon mati")

            def board(self):
                return CLIResult(rp.EXIT_UNREACHABLE, None, "", "daemon mati")

            def chief_latest(self):
                return CLIResult(rp.EXIT_UNREACHABLE, None, "", "daemon mati")

        code, out, _ = self._capture(rp.cmd_doctor, BadApi(), ["doctor"])
        self.assertEqual(code, rp.EXIT_FAIL)
        self.assertIn("✗ daemon", out)

    def test_cmd_threads_empty(self):
        api = StubRiverPilot(CLIResult(0, [], "", ""))
        code, out, _ = self._capture(rp.cmd_threads, api, ["threads"])
        self.assertEqual(code, 0)
        self.assertIn("Tidak ada thread", out)

    def test_parser_rejects_bad_placement(self):
        with self.assertRaises(SystemExit):
            rp.build_parser().parse_args(["threads", "--placement", "dimana"])


if __name__ == "__main__":
    unittest.main()
