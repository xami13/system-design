import argparse
import csv
import random
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Plot staleness vs. end-to-end latency from eventual and strong CSV results."
    )
    parser.add_argument(
        "--eventual",
        default="results_eventual.csv",
        help="Path to eventual-consistency CSV. Default: %(default)s.",
    )
    parser.add_argument(
        "--strong",
        default="results_strong.csv",
        help="Path to strong-consistency CSV. Default: %(default)s.",
    )
    parser.add_argument(
        "--output",
        default="chart.png",
        help="Output chart PNG path. Default: %(default)s.",
    )
    return parser.parse_args(argv)


def load(path: str) -> list[dict]:
    with open(path, newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise ValueError(f"CSV file has no data rows: {path}")
    return rows


def to_float(rows: list[dict], key: str) -> list[float]:
    return [float(r[key]) for r in rows]


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    try:
        eventual = load(args.eventual)
        strong = load(args.strong)
    except (OSError, ValueError, KeyError) as exc:
        print(f"Error loading CSV results: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc

    ev_stale = to_float(eventual, "staleness")
    ev_lat = to_float(eventual, "read_latency_ms")

    st_stale = to_float(strong, "staleness")
    # Strong mode has both wait_ms and read_latency_ms; total is the
    # honest number a client sees end-to-end.
    st_total = [float(r["wait_ms"]) + float(r["read_latency_ms"]) for r in strong]

    fig, ax = plt.subplots(figsize=(9, 5))

    # Eventual: a cloud of points - some stale, all fast.
    ax.scatter(
        ev_stale,
        ev_lat,
        color="tomato",
        alpha=0.6,
        label=f"Eventual (read replica, no WAIT) - n={len(ev_stale)}",
        s=30,
    )

    # Strong: staleness should be 0 - jitter slightly so dots are visible.
    # Jitter is strictly non-negative (uniform in [0, 0.1)) so points hug
    # x=0 on its right side and never spill into negative staleness,
    # which has no physical meaning. A seed keeps the plot reproducible.
    rng = random.Random(42)
    jittered_x = [x + rng.uniform(0.0, 0.1) for x in st_stale]
    ax.scatter(
        jittered_x,
        st_total,
        color="seagreen",
        alpha=0.7,
        label=f"Strong (WAIT 1 + read replica) - n={len(st_stale)}",
        s=30,
    )

    ax.set_xlabel("Staleness (master value minus replica value, >= 0)")
    ax.set_ylabel(
        "End-to-end latency (milliseconds)\n"
        "(eventual = read only; strong = WAIT + read)"
    )
    ax.set_title("Consistency Trade-off: Staleness vs. Latency")
    ax.grid(True, alpha=0.3)
    ax.legend(loc="upper right")

    # Strong points are jittered on the right side of x=0, so the X axis
    # starts cleanly at 0 (no negative staleness - that has no meaning).
    ax.set_xlim(left=0)
    # A vertical guide at staleness = 0 to make the strong column obvious.
    ax.axvline(x=0, color="grey", linestyle="--", alpha=0.4)

    plt.tight_layout()
    plt.savefig(args.output, dpi=150)
    plt.close(fig)
    print(f"Saved {args.output}")

    # Quick terminal summary so the lab is useful without opening the image.
    ev_max_stale = max(ev_stale)
    ev_avg_lat = sum(ev_lat) / len(ev_lat)
    st_max_stale = max(st_stale)
    st_avg_lat = sum(st_total) / len(st_total)

    print()
    print("== Summary ==")
    print(f"Eventual: max staleness = {ev_max_stale}, avg latency = {ev_avg_lat:.2f} ms")
    print(f"Strong:   max staleness = {st_max_stale}, avg latency = {st_avg_lat:.2f} ms")


if __name__ == "__main__":
    main()
