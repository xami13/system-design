import argparse
import csv
import os
import sys
import time

import redis

MASTER_HOST = os.getenv("REDIS_MASTER_HOST", "127.0.0.1")
MASTER_PORT = int(os.getenv("REDIS_MASTER_PORT", "6379"))
REPLICA_HOST = os.getenv("REDIS_REPLICA_HOST", "127.0.0.1")
REPLICA_PORT = int(os.getenv("REDIS_REPLICA_PORT", "6380"))
KEY = os.getenv("REDIS_COUNTER_KEY", "counter")
SAMPLES = 100
WAIT_REPLICAS = 1
WAIT_TIMEOUT_MS = 1000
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
        description="Strong-consistency (read-your-writes) sampler: INCR + WAIT on master, GET on replica."
    )
    parser.add_argument(
        "--samples",
        type=int,
        default=SAMPLES,
        help="Number of write+WAIT+read samples to record. Default: %(default)s.",
    )
    parser.add_argument(
        "--wait-replicas",
        type=int,
        default=WAIT_REPLICAS,
        help="Number of replicas to acknowledge in Redis WAIT. Default: %(default)s.",
    )
    parser.add_argument(
        "--wait-timeout-ms",
        type=int,
        default=WAIT_TIMEOUT_MS,
        help="WAIT timeout in milliseconds. Default: %(default)s.",
    )
    parser.add_argument(
        "--output",
        default="results_strong.csv",
        help="Output CSV path. Default: %(default)s.",
    )
    args = parser.parse_args(argv)
    if args.samples < 1:
        parser.error("--samples must be at least 1")
    if args.wait_replicas < 0:
        parser.error("--wait-replicas must be non-negative")
    if args.wait_timeout_ms < 0:
        parser.error("--wait-timeout-ms must be non-negative")
    return args


def sample_strong(
    master: redis.Redis,
    replica: redis.Redis,
    samples: int,
    wait_replicas: int = WAIT_REPLICAS,
    wait_timeout_ms: int = WAIT_TIMEOUT_MS,
) -> list[dict]:
    # Fresh start.
    master.delete(KEY)
    time.sleep(0.1)

    rows = []
    for i in range(samples):
        # 1) INCR on master.
        master_value = master.incr(KEY)

        # 2) Force replication: WAIT 1 replica, 1000 ms timeout.
        #    Redis blocks here until the replica has acked this write.
        t_wait_start = time.perf_counter()
        acks = master.execute_command("WAIT", wait_replicas, wait_timeout_ms)
        wait_ms = (time.perf_counter() - t_wait_start) * 1000.0

        # 3) Read from replica and time it.
        t0 = time.perf_counter()
        replica_value_raw = replica.get(KEY)
        read_latency_ms = (time.perf_counter() - t0) * 1000.0

        replica_value = (
            0 if replica_value_raw is None else int(replica_value_raw)
        )

        staleness = master_value - replica_value

        # Total latency the client actually paid = WAIT + read.
        total_ms = wait_ms + read_latency_ms

        rows.append(
            {
                "sample": i + 1,
                "master_value": master_value,
                "replica_value": replica_value,
                "staleness": staleness,
                "wait_ms": round(wait_ms, 3),
                "read_latency_ms": round(read_latency_ms, 3),
                "total_latency_ms": round(total_ms, 3),
                "acks": int(acks),
            }
        )

        if (i + 1) % 10 == 0:
            print(
                f"sample {i + 1:3d}: master={master_value} "
                f"replica={replica_value} staleness={staleness} "
                f"wait={wait_ms:.2f}ms read={read_latency_ms:.2f}ms "
                f"acks={acks}"
            )
    return rows


def write_csv(rows: list[dict], out: str = "results_strong.csv") -> str:
    fieldnames = [
        "sample",
        "master_value",
        "replica_value",
        "staleness",
        "wait_ms",
        "read_latency_ms",
        "total_latency_ms",
        "acks",
    ]
    with open(out, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)
    return out


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    master = make_client(MASTER_HOST, MASTER_PORT)
    replica = make_client(REPLICA_HOST, REPLICA_PORT)
    try:
        rows = sample_strong(
            master,
            replica,
            args.samples,
            args.wait_replicas,
            args.wait_timeout_ms,
        )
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

    out = write_csv(rows, args.output)

    max_stale = max(r["staleness"] for r in rows)
    avg_total = sum(r["total_latency_ms"] for r in rows) / len(rows)
    avg_wait = sum(r["wait_ms"] for r in rows) / len(rows)
    short_acks = sum(1 for r in rows if r["acks"] < args.wait_replicas)
    print()
    print(f"Wrote {out} with {len(rows)} rows.")
    print(f"Max staleness observed: {max_stale} (expect 0 with WAIT)")
    print(f"Average wait time:      {avg_wait:.2f} ms")
    print(f"Average total latency:  {avg_total:.2f} ms")
    if short_acks > 0:
        print(
            f"Warning: {short_acks}/{len(rows)} samples received fewer than "
            f"{args.wait_replicas} replica ack(s) before WAIT timed out."
        )


if __name__ == "__main__":
    main()
