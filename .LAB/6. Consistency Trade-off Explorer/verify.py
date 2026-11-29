"""Verification suite for Lab 6: Consistency Trade-off Explorer.

Default mode (`python verify.py`) validates repository files, script syntax,
and runs end-to-end tests against a local in-process RESP2 TCP master-replica
harness (including timeout and unreachable-node failure scenarios) using a
temporary directory so no simulated CSVs or charts are left in the lab folder.

Live mode (`python verify.py --live`) verifies a real running Docker Compose
Redis master-replica pair on 127.0.0.1:6379 and 127.0.0.1:6380 (or env-var
overrides) and generates real results_eventual.csv, results_strong.csv, and
chart.png in the lab directory.
"""

from __future__ import annotations

import argparse
from collections import deque
import csv
import os
import py_compile
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def encode_simple_string(text: str) -> bytes:
    return f"+{text}\r\n".encode("utf-8")


def encode_error(text: str) -> bytes:
    return f"-{text}\r\n".encode("utf-8")


def encode_integer(value: int) -> bytes:
    return f":{value}\r\n".encode("utf-8")


def encode_bulk_string(value: str | None) -> bytes:
    if value is None:
        return b"$-1\r\n"
    raw = value.encode("utf-8")
    return f"${len(raw)}\r\n".encode("utf-8") + raw + b"\r\n"


def encode_array(items: list[bytes]) -> bytes:
    return f"*{len(items)}\r\n".encode("utf-8") + b"".join(items)


def read_resp_command(rfile) -> list[str] | None:
    line = rfile.readline()
    if not line:
        return None
    if line.startswith(b"*"):
        count = int(line[1:].strip())
        parts: list[str] = []
        for _ in range(count):
            header = rfile.readline()
            if not header or not header.startswith(b"$"):
                return None
            length = int(header[1:].strip())
            data = rfile.read(length)
            rfile.read(2)  # CRLF
            parts.append(data.decode("utf-8", errors="replace"))
        return parts
    # Inline command fallback
    return line.decode("utf-8", errors="replace").strip().split()


class SimulatedRedisPair:
    """Minimal TCP RESP2 master-replica pair with controllable async lag.

    Used strictly for automated verification when Docker/Redis is unavailable.
    It does not replace real Docker Compose benchmarking.
    """

    def __init__(self, replication_delay_s: float = 0.012) -> None:
        self.replication_delay_s = replication_delay_s
        self.master_data: dict[str, int] = {}
        self.replica_data: dict[str, int] = {}
        self.master_offset = 0
        self.replica_offset = 0
        self.lock = threading.Lock()
        self.cond = threading.Condition(self.lock)
        self.stop_event = threading.Event()
        self._queue: deque[tuple[float, str, str, int | None, int]] = deque()
        self._queue_cond = threading.Condition(threading.Lock())

        self.master_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.master_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.master_sock.bind(("127.0.0.1", 0))
        self.master_sock.listen(16)
        self.master_sock.settimeout(0.2)
        self.master_port = self.master_sock.getsockname()[1]

        self.replica_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.replica_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.replica_sock.bind(("127.0.0.1", 0))
        self.replica_sock.listen(16)
        self.replica_sock.settimeout(0.2)
        self.replica_port = self.replica_sock.getsockname()[1]

        self._threads = [
            threading.Thread(target=self._accept_loop, args=(self.master_sock, True), daemon=True),
            threading.Thread(target=self._accept_loop, args=(self.replica_sock, False), daemon=True),
            threading.Thread(target=self._replication_worker, daemon=True),
        ]
        for t in self._threads:
            t.start()

    def _schedule_replication(self, op: str, key: str, value: int | None, offset: int) -> None:
        apply_at = time.monotonic() + self.replication_delay_s
        with self._queue_cond:
            self._queue.append((apply_at, op, key, value, offset))
            self._queue_cond.notify()

    def _replication_worker(self) -> None:
        while not self.stop_event.is_set():
            with self._queue_cond:
                while not self._queue and not self.stop_event.is_set():
                    self._queue_cond.wait(timeout=0.05)
                if self.stop_event.is_set():
                    break
                apply_at, op, key, value, offset = self._queue[0]
                wait_s = apply_at - time.monotonic()
                if wait_s > 0:
                    self._queue_cond.wait(timeout=wait_s)
                    continue
                self._queue.popleft()

            with self.cond:
                if op == "DEL":
                    self.replica_data.pop(key, None)
                elif op == "SET" and value is not None:
                    self.replica_data[key] = value
                if offset > self.replica_offset:
                    self.replica_offset = offset
                self.cond.notify_all()

    def _accept_loop(self, srv: socket.socket, is_master: bool) -> None:
        while not self.stop_event.is_set():
            try:
                conn, _ = srv.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            t = threading.Thread(target=self._handle_client, args=(conn, is_master), daemon=True)
            t.start()

    def _handle_client(self, conn: socket.socket, is_master: bool) -> None:
        conn.settimeout(2.0)
        rfile = conn.makefile("rb")
        try:
            while not self.stop_event.is_set():
                try:
                    cmd = read_resp_command(rfile)
                except socket.timeout:
                    continue
                if not cmd:
                    break
                reply = self._dispatch(cmd, is_master)
                conn.sendall(reply)
        except OSError:
            pass
        finally:
            try:
                rfile.close()
            except OSError:
                pass
            try:
                conn.close()
            except OSError:
                pass

    def _dispatch(self, cmd: list[str], is_master: bool) -> bytes:
        op = cmd[0].upper()
        if op == "PING":
            return encode_simple_string("PONG")
        if op == "CLIENT":
            return encode_simple_string("OK")
        if op == "HELLO":
            return encode_error("ERR unknown command 'HELLO'")
        if op == "ROLE":
            if is_master:
                return encode_array(
                    [
                        encode_bulk_string("master"),
                        encode_integer(self.master_offset),
                        encode_array([]),
                    ]
                )
            return encode_array(
                [
                    encode_bulk_string("slave"),
                    encode_bulk_string("127.0.0.1"),
                    encode_integer(self.master_port),
                    encode_bulk_string("connected"),
                    encode_integer(self.replica_offset),
                ]
            )
        if op == "DEL":
            if not is_master:
                return encode_error("READONLY You can't write against a read only replica.")
            deleted = 0
            with self.lock:
                for key in cmd[1:]:
                    if key in self.master_data:
                        del self.master_data[key]
                        deleted += 1
                    self.master_offset += 1
                    offset = self.master_offset
                    self._schedule_replication("DEL", key, None, offset)
            return encode_integer(deleted)
        if op in ("INCR", "INCRBY"):
            if not is_master:
                return encode_error("READONLY You can't write against a read only replica.")
            key = cmd[1]
            amount = int(cmd[2]) if op == "INCRBY" and len(cmd) > 2 else 1
            with self.lock:
                new_val = self.master_data.get(key, 0) + amount
                self.master_data[key] = new_val
                self.master_offset += 1
                offset = self.master_offset
            self._schedule_replication("SET", key, new_val, offset)
            return encode_integer(new_val)
        if op == "GET":
            key = cmd[1]
            with self.lock:
                store = self.master_data if is_master else self.replica_data
                val = store.get(key)
            return encode_bulk_string(None if val is None else str(val))
        if op == "WAIT":
            num_replicas = int(cmd[1])
            timeout_ms = int(cmd[2])
            if num_replicas == 0:
                return encode_integer(1)
            deadline = time.monotonic() + (timeout_ms / 1000.0) if timeout_ms > 0 else None
            with self.cond:
                target_offset = self.master_offset
                while self.replica_offset < target_offset and not self.stop_event.is_set():
                    if deadline is not None:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            break
                        self.cond.wait(timeout=remaining)
                    else:
                        self.cond.wait(timeout=0.05)
                acks = 1 if self.replica_offset >= target_offset else 0
            return encode_integer(acks)
        return encode_error(f"ERR unknown command '{op}'")

    def close(self) -> None:
        self.stop_event.set()
        with self.cond:
            self.cond.notify_all()
        with self._queue_cond:
            self._queue.clear()
            self._queue_cond.notify_all()
        for sock in (self.master_sock, self.replica_sock):
            try:
                sock.close()
            except OSError:
                pass


def find_unused_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def run_script(script_name: str, args: list[str], env_overrides: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env.setdefault("MPLCONFIGDIR", tempfile.gettempdir())
    if env_overrides:
        env.update(env_overrides)
    return subprocess.run(
        [sys.executable, str(LAB_DIR / script_name), *args],
        cwd=str(LAB_DIR),
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )


class Lab6VerificationTests(unittest.TestCase):
    def test_01_required_files_and_docker_compose(self) -> None:
        expected_files = [
            "docker-compose.yml",
            "requirements.txt",
            ".env.example",
            "measure_eventual.py",
            "measure_strong.py",
            "plot.py",
            "README.md",
        ]
        for filename in expected_files:
            path = LAB_DIR / filename
            self.assertTrue(path.is_file(), f"Missing required file: {filename}")

        compose = (LAB_DIR / "docker-compose.yml").read_text(encoding="utf-8")
        for token in [
            "redis-master:",
            "redis-replica:",
            "image: redis:7-alpine",
            '"6379:6379"',
            '"6380:6379"',
            "command: redis-server --replicaof redis-master 6379",
            "labnet:",
            "driver: bridge",
        ]:
            self.assertIn(token, compose, f"Missing expected compose setting: {token}")

    def test_02_python_scripts_compile(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            for script in ["measure_eventual.py", "measure_strong.py", "plot.py", "verify.py"]:
                py_compile.compile(
                    str(LAB_DIR / script),
                    cfile=str(Path(tmp) / f"{script}c"),
                    doraise=True,
                )

    def test_03_eventual_strong_and_plot_end_to_end_harness(self) -> None:
        os.environ.setdefault("MPLCONFIGDIR", tempfile.gettempdir())
        try:
            import matplotlib  # noqa: F401
            import redis  # noqa: F401
        except ImportError as exc:
            self.fail(
                f"Required Python dependency missing ({exc}). "
                "Install dependencies with: pip install -r requirements.txt"
            )

        pair = SimulatedRedisPair(replication_delay_s=0.012)
        try:
            env = {
                "REDIS_MASTER_HOST": "127.0.0.1",
                "REDIS_MASTER_PORT": str(pair.master_port),
                "REDIS_REPLICA_HOST": "127.0.0.1",
                "REDIS_REPLICA_PORT": str(pair.replica_port),
            }
            with tempfile.TemporaryDirectory() as tmp:
                tmp_path = Path(tmp)
                ev_csv = tmp_path / "results_eventual.csv"
                ev_seq_csv = tmp_path / "results_eventual_seq.csv"
                st_csv = tmp_path / "results_strong.csv"
                chart_png = tmp_path / "chart.png"

                # 1. Eventual (concurrent mode)
                res_ev = run_script(
                    "measure_eventual.py",
                    ["--mode", "concurrent", "--samples", "25", "--output", str(ev_csv)],
                    env,
                )
                self.assertEqual(res_ev.returncode, 0, res_ev.stderr)
                with ev_csv.open(newline="", encoding="utf-8") as f:
                    ev_rows = list(csv.DictReader(f))
                self.assertEqual(len(ev_rows), 25)
                self.assertEqual(
                    list(ev_rows[0].keys()),
                    ["sample", "master_value", "replica_value", "staleness", "read_latency_ms", "delay_ms", "mode"],
                )
                ev_staleness = [int(r["staleness"]) for r in ev_rows]
                ev_latency = [float(r["read_latency_ms"]) for r in ev_rows]
                self.assertGreater(max(ev_staleness), 0, "Expected non-zero staleness under async lag")
                self.assertTrue(all(x >= 0 for x in ev_staleness))
                self.assertEqual(ev_rows[0]["mode"], "concurrent")

                # 2. Eventual (sequential mode, delay=0)
                res_seq = run_script(
                    "measure_eventual.py",
                    ["--mode", "sequential", "--delay-ms", "0", "--samples", "10", "--output", str(ev_seq_csv)],
                    env,
                )
                self.assertEqual(res_seq.returncode, 0, res_seq.stderr)
                with ev_seq_csv.open(newline="", encoding="utf-8") as f:
                    seq_rows = list(csv.DictReader(f))
                self.assertEqual(len(seq_rows), 10)
                self.assertEqual(seq_rows[0]["mode"], "sequential")
                self.assertGreater(max(int(r["staleness"]) for r in seq_rows), 0)

                # 3. Strong (INCR + WAIT 1 1000 + GET)
                res_st = run_script(
                    "measure_strong.py",
                    ["--samples", "25", "--output", str(st_csv)],
                    env,
                )
                self.assertEqual(res_st.returncode, 0, res_st.stderr)
                with st_csv.open(newline="", encoding="utf-8") as f:
                    st_rows = list(csv.DictReader(f))
                self.assertEqual(len(st_rows), 25)
                self.assertEqual(
                    list(st_rows[0].keys()),
                    [
                        "sample",
                        "master_value",
                        "replica_value",
                        "staleness",
                        "wait_ms",
                        "read_latency_ms",
                        "total_latency_ms",
                        "acks",
                    ],
                )
                for r in st_rows:
                    self.assertEqual(int(r["staleness"]), 0)
                    self.assertEqual(int(r["acks"]), 1)
                    expected_total = float(r["wait_ms"]) + float(r["read_latency_ms"])
                    self.assertAlmostEqual(float(r["total_latency_ms"]), expected_total, delta=0.003)

                avg_ev_lat = sum(ev_latency) / len(ev_latency)
                avg_st_total = sum(float(r["total_latency_ms"]) for r in st_rows) / len(st_rows)
                self.assertGreater(
                    avg_st_total,
                    avg_ev_lat,
                    f"Expected strong total latency ({avg_st_total:.2f}ms) > eventual read latency ({avg_ev_lat:.2f}ms)",
                )

                # 4. Plot chart
                res_plot = run_script(
                    "plot.py",
                    ["--eventual", str(ev_csv), "--strong", str(st_csv), "--output", str(chart_png)],
                )
                self.assertEqual(res_plot.returncode, 0, res_plot.stderr)
                self.assertIn("== Summary ==", res_plot.stdout)
                self.assertTrue(chart_png.is_file())
                png_bytes = chart_png.read_bytes()
                self.assertTrue(png_bytes.startswith(PNG_SIGNATURE), "Output is not a valid PNG")
                self.assertGreater(len(png_bytes), 5000, "Generated chart PNG is unexpectedly small")
        finally:
            pair.close()

    def test_04_failure_wait_timeout_records_zero_acks_and_staleness(self) -> None:
        # Simulate severe lag (250 ms) with a tight WAIT timeout (25 ms)
        pair = SimulatedRedisPair(replication_delay_s=0.25)
        try:
            env = {
                "REDIS_MASTER_HOST": "127.0.0.1",
                "REDIS_MASTER_PORT": str(pair.master_port),
                "REDIS_REPLICA_HOST": "127.0.0.1",
                "REDIS_REPLICA_PORT": str(pair.replica_port),
            }
            with tempfile.TemporaryDirectory() as tmp:
                st_csv = Path(tmp) / "results_timeout.csv"
                res = run_script(
                    "measure_strong.py",
                    ["--samples", "3", "--wait-timeout-ms", "25", "--output", str(st_csv)],
                    env,
                )
                self.assertEqual(res.returncode, 0, res.stderr)
                self.assertIn("Warning:", res.stdout)
                with st_csv.open(newline="", encoding="utf-8") as f:
                    rows = list(csv.DictReader(f))
                self.assertEqual(len(rows), 3)
                self.assertTrue(any(int(r["acks"]) == 0 for r in rows))
                self.assertTrue(any(int(r["staleness"]) > 0 for r in rows))
        finally:
            pair.close()

    def test_05_failure_unreachable_redis_exits_cleanly(self) -> None:
        unused_port = find_unused_port()
        env = {
            "REDIS_MASTER_HOST": "127.0.0.1",
            "REDIS_MASTER_PORT": str(unused_port),
            "REDIS_REPLICA_HOST": "127.0.0.1",
            "REDIS_REPLICA_PORT": str(unused_port),
        }
        with tempfile.TemporaryDirectory() as tmp:
            res_ev = run_script(
                "measure_eventual.py",
                ["--samples", "2", "--output", str(Path(tmp) / "ev.csv")],
                env,
            )
            self.assertEqual(res_ev.returncode, 1)
            self.assertIn("Error communicating with Redis", res_ev.stderr)

            res_st = run_script(
                "measure_strong.py",
                ["--samples", "2", "--output", str(Path(tmp) / "st.csv")],
                env,
            )
            self.assertEqual(res_st.returncode, 1)
            self.assertIn("Error communicating with Redis", res_st.stderr)

    def test_06_failure_plot_missing_csv_exits_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = run_script(
                "plot.py",
                [
                    "--eventual",
                    str(Path(tmp) / "missing_ev.csv"),
                    "--strong",
                    str(Path(tmp) / "missing_st.csv"),
                    "--output",
                    str(Path(tmp) / "chart.png"),
                ],
            )
            self.assertEqual(res.returncode, 1)
            self.assertIn("Error loading CSV results", res.stderr)


def run_live_verification() -> int:
    """Verify a real running Redis master-replica pair and produce chart.png."""
    try:
        import redis
    except ImportError as exc:
        print(f"Missing dependency: {exc}. Run: pip install -r requirements.txt", file=sys.stderr)
        return 1

    master_host = os.getenv("REDIS_MASTER_HOST", "127.0.0.1")
    master_port = int(os.getenv("REDIS_MASTER_PORT", "6379"))
    replica_host = os.getenv("REDIS_REPLICA_HOST", "127.0.0.1")
    replica_port = int(os.getenv("REDIS_REPLICA_PORT", "6380"))

    master = redis.Redis(host=master_host, port=master_port, socket_connect_timeout=3, socket_timeout=5)
    replica = redis.Redis(host=replica_host, port=replica_port, socket_connect_timeout=3, socket_timeout=5)
    try:
        assert master.ping() is True
        assert replica.ping() is True
        master_role = master.execute_command("ROLE")
        replica_role = replica.execute_command("ROLE")
        m_name = master_role[0].decode() if isinstance(master_role[0], bytes) else str(master_role[0])
        r_name = replica_role[0].decode() if isinstance(replica_role[0], bytes) else str(replica_role[0])
        r_state = replica_role[3].decode() if len(replica_role) > 3 and isinstance(replica_role[3], bytes) else ""
        print(f"Live ROLE check: master={m_name}, replica={r_name} ({r_state})")
        if m_name != "master" or r_name not in ("slave", "replica") or r_state != "connected":
            print("Replica is not connected to master.", file=sys.stderr)
            return 1
    except Exception as exc:
        print(f"Live Redis check failed: {exc}", file=sys.stderr)
        return 1
    finally:
        master.close()
        replica.close()

    for script in ["measure_eventual.py", "measure_strong.py", "plot.py"]:
        print(f"\n--- Running {script} ---")
        res = run_script(script, [])
        print(res.stdout, end="")
        if res.stderr:
            print(res.stderr, end="", file=sys.stderr)
        if res.returncode != 0:
            return res.returncode

    with (LAB_DIR / "results_strong.csv").open(newline="", encoding="utf-8") as f:
        strong_rows = list(csv.DictReader(f))
    if any(int(r["staleness"]) != 0 or int(r["acks"]) < 1 for r in strong_rows):
        print("Live strong consistency check failed: saw non-zero staleness or acks < 1.", file=sys.stderr)
        return 1

    chart = LAB_DIR / "chart.png"
    if not chart.is_file() or not chart.read_bytes().startswith(PNG_SIGNATURE):
        print("Live check failed: chart.png was not generated as a valid PNG.", file=sys.stderr)
        return 1

    print("\nLive verification passed: ROLE connected, strong staleness=0, chart.png created.")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify Lab 6 deliverables.")
    parser.add_argument(
        "--live",
        action="store_true",
        help="Run against a real running Docker Compose Redis master-replica pair.",
    )
    args, remaining = parser.parse_known_args()
    if args.live:
        raise SystemExit(run_live_verification())

    suite = unittest.defaultTestLoader.loadTestsFromTestCase(Lab6VerificationTests)
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    raise SystemExit(0 if result.wasSuccessful() else 1)


if __name__ == "__main__":
    main()
