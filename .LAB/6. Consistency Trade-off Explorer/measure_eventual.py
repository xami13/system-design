import argparse
import csv
import os
import sys
import threading
import time

import redis

MASTER_HOST = os.getenv("REDIS_MASTER_HOST", "127.0.0.1")
MASTER_PORT = int(os.getenv("REDIS_MASTER_PORT", "6379"))
REPLICA_HOST = os.getenv("REDIS_REPLICA_HOST", "127.0.0.1")
REPLICA_PORT = int(os.getenv("REDIS_REPLICA_PORT", "6380"))
KEY = os.getenv("REDIS_COUNTER_KEY", "counter")
SAMPLES = 100
DEFAULT_DELAY_MS = 0.5
SOCKET_TIMEOUT_S = 5.0


def make_client(host: str, port: int) -> redis.Redis:
    return redis.Redis(
        host=host,
        port=port,
        socket_connect_timeout=SOCKET_TIMEOUT_S,
        socket_timeout=SOCKET_TIMEOUT_S,
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Eventual-consistency sampler: INCR on master, GET on replica."
    )
    parser.add_argument(
        "--mode",
        choices=["sequential", "concurrent"],
        default="concurrent",
        help=(
            "Sampling mode. 'sequential' = one client writes then reads. "
            "'concurrent' = writer thread + reader thread race each other. "
            "Default: %(default)s."
        ),
    )
    parser.add_argument(
        "--delay-ms",
        type=float,
        default=DEFAULT_DELAY_MS,
        help=(
            "Sleep between INCR and GET, in milliseconds (sequential mode only). "
            "Surfaces the divergence window when replication is slow. "
            "Default: %(default)s. Use 0 for the immediate-read baseline."
        ),
    )
    parser.add_argument(
        "--samples",
        type=int,
        default=SAMPLES,
        help="Number of read samples to record. Default: %(default)s.",
    )
    parser.add_argument(
        "--output",
        default="results_eventual.csv",
        help="Output CSV path. Default: %(default)s.",
    )
    args = parser.parse_args(argv)
    if args.samples < 1:
        parser.error("--samples must be at least 1")
    return args


def reset_counter(master: redis.Redis) -> None:
    master.delete(KEY)
    # The replica copies the master asynchronously, so a small sleep helps.
    time.sleep(0.1)


def sample_sequential(
    master: redis.Redis,
    replica: redis.Redis,
    delay_seconds: float,
    samples: int,
) -> list[dict]:
    """One client writes then reads. Returns one row per sample."""
    rows = []
    for i in range(samples):
        master_value = master.incr(KEY)

        if delay_seconds > 0:
            time.sleep(delay_seconds)

        t0 = time.perf_counter()
        replica_value_raw = replica.get(KEY)
        read_latency_ms = (time.perf_counter() - t0) * 1000.0

        replica_value = int(replica_value_raw) if replica_value_raw else 0
        staleness = master_value - replica_value

        rows.append(
            {
                "sample": i + 1,
                "master_value": master_value,
                "replica_value": replica_value,
                "staleness": staleness,
                "read_latency_ms": round(read_latency_ms, 3),
            }
        )

        if (i + 1) % 10 == 0:
            print(
                f"sample {i + 1:3d}: master={master_value} "
                f"replica={replica_value} staleness={staleness} "
                f"latency={read_latency_ms:.2f}ms"
            )
    return rows


def sample_concurrent(
    samples: int,
    master_host: str = MASTER_HOST,
    master_port: int = MASTER_PORT,
    replica_host: str = REPLICA_HOST,
    replica_port: int = REPLICA_PORT,
) -> list[dict]:
    """Writer thread does continuous INCRs; reader thread samples the replica."""
    rows: list[dict] = []
    rows_lock = threading.Lock()
    stop = threading.Event()
    errors: list[BaseException] = []

    def writer() -> None:
        local = make_client(master_host, master_port)
        n = 0
        try:
            while not stop.is_set():
                local.incr(KEY)
                n += 1
                # Tiny yield so the reader gets CPU. The write rate is still
                # much higher than the replica can drain in single-digit-ms.
                if n % 5 == 0:
                    time.sleep(0)
        except BaseException as exc:  # pragma: no cover - surfaced to main thread
            errors.append(exc)
            stop.set()
        finally:
            local.close()

    def reader() -> None:
        local_writer = make_client(master_host, master_port)
        local_replica = make_client(replica_host, replica_port)
        try:
            for i in range(samples):
                if stop.is_set():
                    break
                t0 = time.perf_counter()
                replica_raw = local_replica.get(KEY)
                read_latency_ms = (time.perf_counter() - t0) * 1000.0

                master_raw = local_writer.get(KEY)
                master_value = int(master_raw) if master_raw else 0
                replica_value = int(replica_raw) if replica_raw else 0
                staleness = master_value - replica_value

                row = {
                    "sample": i + 1,
                    "master_value": master_value,
                    "replica_value": replica_value,
                    "staleness": staleness,
                    "read_latency_ms": round(read_latency_ms, 3),
                }
                with rows_lock:
                    rows.append(row)

                if (i + 1) % 10 == 0:
                    print(
                        f"sample {i + 1:3d}: master={master_value} "
                        f"replica={replica_value} staleness={staleness} "
                        f"latency={read_latency_ms:.2f}ms"
                    )
        except BaseException as exc:
            errors.append(exc)
            stop.set()
        finally:
            local_writer.close()
            local_replica.close()

    w = threading.Thread(target=writer, daemon=True)
    r = threading.Thread(target=reader)
    w.start()
    r.start()
    r.join()
    stop.set()
    w.join(timeout=1.0)

    if errors:
        raise errors[0]
    return rows


def write_csv(rows: list[dict], delay_ms: float, mode: str, out: str = "results_eventual.csv") -> str:
    fieldnames = [
        "sample",
        "master_value",
        "replica_value",
        "staleness",
        "read_latency_ms",
        "delay_ms",
        "mode",
    ]
    with open(out, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for row in rows:
            writer.writerow(
                {
                    "sample": row["sample"],
                    "master_value": row["master_value"],
                    "replica_value": row["replica_value"],
                    "staleness": row["staleness"],
                    "read_latency_ms": row["read_latency_ms"],
                    "delay_ms": delay_ms,
                    "mode": mode,
                }
            )
    return out


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    delay_seconds = max(0.0, args.delay_ms / 1000.0)

    master = make_client(MASTER_HOST, MASTER_PORT)
    replica = make_client(REPLICA_HOST, REPLICA_PORT)
    try:
        reset_counter(master)

        if args.mode == "sequential":
            rows = sample_sequential(master, replica, delay_seconds, args.samples)
        else:
            rows = sample_concurrent(args.samples, MASTER_HOST, MASTER_PORT, REPLICA_HOST, REPLICA_PORT)
    except redis.RedisError as exc:
        print(
            f"Error communicating with Redis (master={MASTER_HOST}:{MASTER_PORT}, "
            f"replica={REPLICA_HOST}:{REPLICA_PORT}): {exc}",
            file=sys.stderr,
        )
        raise SystemExit(1) from exc
    finally:
        master.close()
        replica.close()

    out = write_csv(rows, args.delay_ms, args.mode, args.output)

    max_stale = max(r["staleness"] for r in rows)
    avg_lat = sum(r["read_latency_ms"] for r in rows) / len(rows)
    print()
    print(f"Wrote {out} with {len(rows)} rows.")
    print(f"Mode: {args.mode}")
    print(f"Delay between INCR and GET: {args.delay_ms} ms")
    print(f"Max staleness observed: {max_stale}")
    print(f"Average read latency:   {avg_lat:.2f} ms")


if __name__ == "__main__":
    main()
