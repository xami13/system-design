# Consistency Trade-off Explorer

[Lab source image](../src/6.%20Consistency%20Trade-off%20Explorer.png)

When data lives on more than one server, every system designer faces one unavoidable question: **how soon does a write become visible on the other servers?** Answering "right away, even if another copy is still catching up" gives you **eventual consistency** (fast reads, possible old data). Answering "hold on until the copy confirms it has the new value" gives you **strong consistency** (fresh data, slower responses).

This lab builds a small replicated counter in Redis with Docker Compose, measures both consistency styles across 100 samples, and plots **staleness vs. end-to-end latency** in `chart.png`.

## Objective, deliverable, and acceptance criteria

**Objectives (from the lab image):**

1. Spin up a Redis master-replica pair with Docker Compose (`redis-master` on host port `6379`, `redis-replica` on host port `6380`).
2. Measure the **divergence window** (staleness in writes) and **latency** under eventual consistency and strong consistency (`WAIT 1 1000`).
3. Plot staleness vs. latency from the recorded CSV files.

**Deliverable:**

A `chart.png` scatter plot comparing both runs:

- **Eventual consistency:** a cloud of points with low latency and non-zero staleness when writes outpace background replication.
- **Strong consistency (read-your-writes):** points pinned at `staleness = 0` with higher end-to-end latency (`wait_ms + read_latency_ms`).

**Acceptance criteria:**

| Criterion | How it is checked |
| --- | --- |
| Docker Compose defines a two-node Redis 7 pair on bridge network `labnet` | `docker-compose.yml` structure check in `verify.py` + `docker compose ps` and `docker exec redis-replica redis-cli ROLE` |
| Eventual sampler writes `results_eventual.csv` and captures non-zero staleness under active writes | `measure_eventual.py` CSV schema, positive latency, and `max_staleness > 0` |
| Strong sampler issues `WAIT 1 1000` after each `INCR`, writes `results_strong.csv`, and records `staleness = 0` with `acks = 1` | `measure_strong.py` CSV schema, `acks == 1`, `staleness == 0`, and `total_latency_ms = wait_ms + read_latency_ms` |
| Plotter reads both CSVs and generates a valid `chart.png` with reproducible non-negative jitter for strong points | `plot.py` PNG signature check, non-negative jitter, and terminal summary |
| Failure paths degrade cleanly rather than silently misreporting | `verify.py` tests `WAIT` timeout (`acks = 0`, `staleness > 0`), unreachable Redis exit code `1`, and missing CSV exit code `1` |

> **Environment note:** The host used to build this lab did not have Docker Engine or `redis-server` installed, so live Docker Compose benchmarks have not been executed on this machine yet. All scripts, failure paths, and PNG chart rendering were verified locally with a real TCP RESP2 master-replica test harness (see [verification.md](verification.md)). Run the Docker Compose commands below on any machine with Docker to generate live `results_eventual.csv`, `results_strong.csv`, and `chart.png`.

## Starting from zero

Before touching Docker or Python, define every building block:

- **Node:** One running server process (here, one Redis container) participating in a system.
- **Redis:** An in-memory key-value data store. In this lab it stores a single integer key named `counter`.
- **Master (primary):** The Redis node that accepts writes (`INCR counter`, `DEL counter`). Think of it as the **official notebook** where every `+1` is recorded first. Here it listens on port `6379`.
- **Replica (follower):** A second Redis node that maintains a copy of the master's data and serves reads (`GET counter`). Think of it as a **helper notebook** that copies the official notebook so readers don't overload the master. Here it listens on host port `6380` (mapped to container port `6379`).
- **Asynchronous replication:** After the master commits a write in its own memory, it replies **"Done!"** to the client immediately so writes stay fast, and sends the change to the replica in the background. Because copying happens *after* the reply, anyone reading the replica before the copy arrives sees the previous value.
- **Synchronous replication (wait-for-replica):** The master holds the client's request until the replica acknowledges that it received and applied the write.
- **Eventual consistency:** Writes spread to replicas *eventually*. A client reading from a replica that has not caught up yet receives a **stale** (outdated) value. Once writes stop and pending copies finish arriving, the master and replica converge (`staleness = 0`).
- **Strong consistency (in this lab, read-your-writes):** After a write finishes and `WAIT` succeeds, that same client's next read from the replica sees the new value. Notice the scope limit: in this lab, `WAIT` guarantees freshness for the writer who waited — not full global linearizability for every other client reading in parallel while new writes arrive.
- **Divergence window (staleness / writes behind):** How many `+1` updates the master already has that the replica has not copied yet: `staleness = master_value - replica_value`. If the master is at `100` and the replica is at `97`, the replica is `3` writes behind.
- **Read latency:** How long a read takes end-to-end, in milliseconds, from sending the request to receiving the answer.
- **Atomic write (`INCR`):** An operation that completes as one indivisible step — never half-applied. If three clients call `INCR counter` at the same time starting from `100`, Redis produces `101`, `102`, and `103` with no lost increments.
- **Redis `WAIT numreplicas timeout`:** A 3-part command sent to the master right after a write:

```text
WAIT      1                   1000
 ^        ^                    ^
 |        |                    |
Pause   until 1 replica     give up after 1000 ms
        confirms the copy   (1 second) so the app never freezes forever
```

When `WAIT 1 1000` finishes, the master replies with one number (`acks` = acknowledgments): `1` means the replica confirmed it copied the write; `0` means time ran out before any replica confirmed, so the replica may still be behind.

Think of `WAIT` like waiting beside a friend while they finish copying a line from your notebook before you walk into the next room to read from their notebook. Without waiting, you walk away immediately (fast), but their page may still be one or two lines behind (stale).

Where that analogy stops matching a real distributed system: a real network can drop packets or partition completely, so `WAIT` can hit its timeout and return `0` acknowledgments — meaning the replica still does *not* have the write. Also, Redis `WAIT` confirms in-memory replication to the replica, not guaranteed survival across a sudden crash of both nodes or an unclean failover.

## Architecture and how the two modes work

Two Redis 7 containers share a Docker bridge network named `labnet`. Both containers listen on `6379` inside Docker; Docker exposes `redis-master` on host `127.0.0.1:6379` and `redis-replica` on host `127.0.0.1:6380`.

```mermaid
flowchart LR
    Client["Python measurement script"]
    Master["redis-master (host :6379)"]
    Replica["redis-replica (host :6380)"]

    Client -->|"1. INCR counter (write)"| Master
    Master -.->|"Background async replication (labnet)"| Replica
    Client -->|"Eventual: immediate GET counter"| Replica
    Client -->|"Strong: WAIT 1 1000"| Master
    Master -.->|"Wait until replica acks"| Replica
    Client -->|"Strong: GET counter after WAIT returns"| Replica
```

Both modes write to the master and read from the replica. The only difference is whether the client inserts `WAIT 1 1000` between the write and the read.

### Eventual consistency path

In eventual mode, writes go to the master while reads hit the replica directly without waiting for replication to finish.

```mermaid
sequenceDiagram
    participant C as Client
    participant M as Redis Master (:6379)
    participant R as Redis Replica (:6380)

    C->>M: INCR counter
    M-->>C: OK (master = 100)
    M--)R: Async replication (in flight)
    C->>R: GET counter (immediate, no WAIT)
    R-->>C: 97 (stale by 3 writes, low latency)
    Note over R: Replication arrives shortly after (replica catches up to 100)
```

Because the client only pays for one local round-trip (`GET counter`) to the replica, read latency stays very low — at the cost of reading an older value whenever replication is still in flight.

### Strong consistency path (`WAIT 1 1000`)

In strong mode, the client pauses at the master with `WAIT 1 1000` before asking the replica for the value.

```mermaid
sequenceDiagram
    participant C as Client
    participant M as Redis Master (:6379)
    participant R as Redis Replica (:6380)

    C->>M: INCR counter
    M-->>C: OK (master = 100)
    C->>M: WAIT 1 1000
    M--)R: Async replication (counter = 100)
    R-->>M: Replica ACK (offset confirmed)
    M-->>C: 1 (replica acknowledged)
    C->>R: GET counter
    R-->>C: 100 (staleness = 0, higher total latency)
```

Now the client pays **two** costs before getting the answer: the `WAIT` time (`wait_ms`) plus the replica read round-trip (`read_latency_ms`). That sum is the honest end-to-end latency plotted on the chart.

### Divergence window ("writes behind") and catch-up

Every `+1` sent to the counter is one write (`INCR counter`). Imagine a clicker counter at a concert door: if the master has counted `10` people while the replica has only copied up to `7`, the replica is missing `3` clicks (`8`, `9`, `10`) — so it is **3 writes behind** (`staleness = 10 - 7 = 3`):

```text
Master:   1  2  3  4  5  6  7  8  9  10   (has all 10 writes)
Replica:  1  2  3  4  5  6  7  _  _  _    (3 writes behind)
```

When writes arrive faster than the replica can apply them, this gap stays open. Once writes stop (assuming the replica link stays healthy), the replica drains the backlog and converges to `staleness = 0`.

```mermaid
flowchart LR
    M["Redis Master (:6379) — counter = 100"] -.->|"Lag = 3 writes (100 - 97)"| T0["t0: Replica = 97"]
    T0 -->|"replication event"| T1["t1: Replica = 98"]
    T1 -->|"replication event"| T2["t2: Replica = 99"]
    T2 -->|"converged"| T3["t3: Replica = 100"]
```

### Atomic increments under concurrency

Even when several clients increment the same key concurrently, Redis executes each `INCR` atomically on its single-threaded command loop, so no update is lost or half-written.

```mermaid
flowchart LR
    A["Client A: INCR counter"] --> M["Redis Master (:6379)"]
    B["Client B: INCR counter"] --> M
    C["Client C: INCR counter"] --> M
    M --> S["Atomic sequence: 100 -> 101 -> 102 -> 103"]
```

### Failure path: when `WAIT` times out

`WAIT 1 1000` is a **bounded** wait, not a guarantee that the replica is healthy. If the replica is disconnected or lags beyond the timeout, `WAIT` returns `0` instead of `1`, and a follow-up read from the replica can still return stale data.

```mermaid
sequenceDiagram
    participant C as Client
    participant M as Redis Master (:6379)
    participant R as Redis Replica (:6380)

    C->>M: INCR counter
    M-->>C: OK (master = 42)
    C->>M: WAIT 1 1000
    M--xR: Replication delayed or link broken
    Note over M: 1000 ms timeout expires
    M-->>C: 0 (0 replicas acknowledged!)
    C->>R: GET counter
    R-->>C: 39 (stale read despite WAIT)
```

`measure_strong.py` records the exact `acks` count in `results_strong.csv` and prints a warning if any sample receives fewer acknowledgments than requested.

In plain English, that failure sequence is five steps:
1. The client tells the master to add `1` (`INCR counter`), and the master replies `42`.
2. The client tells the master `WAIT 1 1000` (pause up to 1 second until the replica copies `42`).
3. The network link to the replica is slow or broken, so 1 second passes with no reply.
4. The master warns the client with `acks = 0` (*nobody confirmed in time*).
5. If the client ignores that warning and calls `GET counter` on the replica anyway, it still gets `39` (3 writes behind).

**What a real application should do on `acks = 0`:** `WAIT` warns you — it does not block you from reading stale data, and the app does not manually trigger replication (the master and replica handle replication automatically). Waiting indefinitely for a replica that may be crashed or disconnected would hang the user. For critical reads (like a bank balance or seat booking), the safest responses to `acks = 0` are to **fall back to reading directly from the master** (accepting extra master load to preserve freshness) or **return a safe temporary error ("please retry")**.

### Data pipeline from Redis to `chart.png`

```mermaid
flowchart LR
    E["measure_eventual.py"] -->|"writes"| ECSV["results_eventual.csv"]
    S["measure_strong.py"] -->|"writes"| SCSV["results_strong.csv"]
    ECSV -->|"reads staleness + read_latency_ms"| P["plot.py"]
    SCSV -->|"reads staleness + wait_ms + read_latency_ms"| P
    P -->|"saves DPI=150 scatter plot"| IMG["chart.png"]
    P -->|"prints"| SUM["Terminal == Summary =="]
```

## Files

```text
6. Consistency Trade-off Explorer/
├── README.md              # Lab explanation, architecture, setup, walkthrough, and caveats
├── docker-compose.yml     # Redis 7 master (:6379) and replica (:6380) on bridge network labnet
├── requirements.txt       # Python client and plotting dependencies (redis, matplotlib)
├── .env.example           # Optional host/port/key overrides (defaults match Docker Compose)
├── measure_eventual.py    # Eventual consistency sampler (concurrent and sequential modes)
├── measure_strong.py      # Strong consistency (INCR + WAIT 1 1000 + GET) sampler
├── plot.py                # Reads both CSVs and draws chart.png + prints summary
├── verify.py              # Automated RESP2 harness tests + optional --live Docker check
└── verification.md        # Dated verification log separating harness tests from live Docker run
```

| File | Responsibility |
| --- | --- |
| [docker-compose.yml](docker-compose.yml) | Starts `redis-master` and `redis-replica` (`redis:7-alpine`) connected over bridge network `labnet`, with `--replicaof redis-master 6379`. |
| [requirements.txt](requirements.txt) | Declares `redis` and `matplotlib` with version ranges compatible across Python 3.9–3.14 (source pins noted inside). |
| [.env.example](.env.example) | Documents optional environment variables (`REDIS_MASTER_HOST`, `REDIS_MASTER_PORT`, `REDIS_REPLICA_HOST`, `REDIS_REPLICA_PORT`, `REDIS_COUNTER_KEY`). |
| [measure_eventual.py](measure_eventual.py) | Measures eventual consistency (`--mode concurrent` default or `--mode sequential --delay-ms ...`) and writes `results_eventual.csv`. |
| [measure_strong.py](measure_strong.py) | Measures `INCR` + `WAIT 1 1000` + replica `GET`, tracks `wait_ms`, `read_latency_ms`, `total_latency_ms`, and `acks`, and writes `results_strong.csv`. |
| [plot.py](plot.py) | Plots `(staleness, latency)` from both CSVs into `chart.png` using headless-safe `Agg` rendering and prints a terminal summary. |
| [verify.py](verify.py) | Runs 6 automated checks (structure, syntax, RESP2 harness end-to-end, `WAIT` timeout failure, unreachable Redis failure, missing CSV failure), plus `--live` mode for a real Docker Compose pair. |
| [verification.md](verification.md) | Records executed checks, observed numbers from the harness, and the exact live-Docker environment blocker. |

## Setup, run, and verification commands

Run every command from inside the lab directory:

```powershell
# PowerShell — change into the lab directory
Set-Location ".LAB\6. Consistency Trade-off Explorer"
```

```bash
# Bash (Linux / macOS / WSL 2) — change into the lab directory
cd ".LAB/6. Consistency Trade-off Explorer"
```

### Step 1: Create a virtual environment and install Python dependencies

The source lab pins `redis==5.0.1` and `matplotlib==3.8.2` (works directly on Python 3.9–3.12). On Python 3.13 or 3.14, `matplotlib==3.8.2` has no prebuilt wheels, so use `requirements.txt` (`redis>=5.0.1,<6.0.0`, `matplotlib>=3.8.2,<4.0.0`).

```bash
# Bash (Linux / macOS / WSL 2)
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
# Or, on Python 3.9-3.12 to match the exact course pins:
# pip install redis==5.0.1 matplotlib==3.8.2
python -c "import redis, matplotlib; print(redis.__version__, matplotlib.__version__)"
```

```powershell
# PowerShell (Windows)
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -c "import redis, matplotlib; print(redis.__version__, matplotlib.__version__)"
```

Expected result: both version numbers print without import errors (for example, `5.0.1 3.8.2` on Python 3.12, or `5.3.1 3.10.8` on Python 3.14).

### Step 2: Start the Redis master-replica pair with Docker Compose

Requires Docker Engine with the Compose plugin (`docker compose`).

```bash
# Bash or PowerShell (from the lab folder)
docker compose up -d
docker compose ps
docker exec redis-replica redis-cli ROLE
```

Expected results:

- `docker compose ps` shows both `redis-master` (`0.0.0.0:6379->6379/tcp`) and `redis-replica` (`0.0.0.0:6380->6379/tcp`) with status `Up`.
- `docker exec redis-replica redis-cli ROLE` outputs five lines similar to:

```text
slave
redis-master
6379
connected
84
```

Why does Redis print `slave` when `docker-compose.yml` used `--replicaof`? Redis kept the string `"slave"` in the `ROLE` command reply for backward compatibility with older clients and monitoring tools. Seeing `slave`, `redis-master`, `6379`, and `connected` confirms the replica is actively following the master.

### Step 3: Measure eventual consistency

```bash
# Bash or PowerShell (venv active)
python measure_eventual.py
```

This runs 100 samples in the default `--mode concurrent` (a writer thread continuously calling `INCR` on the master while a reader thread samples the replica) and writes `results_eventual.csv`.

What to expect:

- One progress line every 10 samples (`sample  10: master=... replica=... staleness=... latency=...ms`).
- Sub-millisecond to low-millisecond `read_latency_ms` on a local Docker bridge.
- Non-zero staleness cloud (typically `0–3` writes on a quiet local host, with occasional spikes around `~10–12`).

To compare against a single-client baseline, run sequential mode:

```bash
python measure_eventual.py --mode sequential --delay-ms 0
```

### Step 4: Measure strong consistency (`WAIT 1 1000`)

```bash
# Bash or PowerShell (venv active)
python measure_strong.py
```

This runs 100 samples of `INCR` → `WAIT 1 1000` → replica `GET` and writes `results_strong.csv`.

> **Note on the source image:** In Step 10 of the course screenshot, the terminal image accidentally repeats Step 9's `measure_eventual.py` output. Running `measure_strong.py` actually prints lines containing `wait=...ms read=...ms acks=1` and a summary ending with `Wrote results_strong.csv with 100 rows.`, `Max staleness observed: 0 (expect 0 with WAIT)`, `Average wait time`, and `Average total latency`.

### Step 5: Plot the trade-off chart

```bash
# Bash or PowerShell (venv active)
python plot.py
```

This reads `results_eventual.csv` and `results_strong.csv`, saves `chart.png` at 150 DPI, and prints:

```text
Saved chart.png

== Summary ==
Eventual: max staleness = ..., avg latency = ... ms
Strong:   max staleness = 0.0, avg latency = ... ms
```

### Step 6: Run automated verification

Without Docker (runs static checks + local TCP RESP2 master-replica harness + failure scenarios in a temporary directory without touching workspace CSVs):

```bash
# Bash or PowerShell (venv active)
python verify.py
```

With Docker Compose running (verifies live `ROLE`, runs all three scripts, checks `staleness == 0` and `acks == 1`, and validates `chart.png`):

```bash
# Bash or PowerShell (venv active, Docker containers up)
python verify.py --live
```

## Code walkthrough and key design decisions

### 1. Why `measure_eventual.py` defaults to `--mode concurrent`

On a single-host Docker bridge, replication takes only a fraction of a millisecond. In `sample_sequential()` ([measure_eventual.py](measure_eventual.py)), a single thread writes `INCR`, optionally sleeps `--delay-ms`, and then calls `GET`. By the time Python sends the `GET`, a fast local replica often has already caught up, hiding the divergence window.

In `sample_concurrent()` ([measure_eventual.py](measure_eventual.py)):

- `writer()` opens its own connection to `127.0.0.1:6379` and calls `INCR counter` continuously (yielding every 5 increments with `time.sleep(0)` so the reader thread gets CPU time).
- `reader()` times `local_replica.get(KEY)` first, then fetches `local_writer.get(KEY)` from the master and computes `staleness = master_value - replica_value`.

**Important measurement nuance:** Because `reader()` queries the master *immediately after* querying the replica while `writer()` is still running, the measured `staleness` equals genuine replication lag *plus* any increments that happened during the short window between those two `GET` calls. It reliably demonstrates how reads lag behind concurrent writes, but it is an upper bound on instantaneous replication lag rather than a synchronized snapshot.

### 2. Why `measure_strong.py` adds `wait_ms + read_latency_ms`

In `sample_strong()` ([measure_strong.py](measure_strong.py)):

1. `master.incr(KEY)` writes the new counter value on the master.
2. `master.execute_command("WAIT", wait_replicas, wait_timeout_ms)` blocks until the replica acknowledges the write, timed as `wait_ms`.
3. `replica.get(KEY)` reads from the replica, timed as `read_latency_ms`.
4. `total_ms = wait_ms + read_latency_ms` records the full latency the client waited for freshness.

Think of a pizza counter: grabbing a slice already sitting on the shelf takes `1 second` (eventual mode). Waiting `10 seconds` for a fresh pizza to come out of the oven (`wait_ms`) and then `1 second` to pick it up (`read_latency_ms`) really took `11 seconds`. Starting the stopwatch only for the final `GET` hides the `WAIT` pause and makes strong consistency look artificially just as fast as eventual consistency.

```mermaid
flowchart LR
    subgraph E["Eventual stopwatch"]
        E1["GET from replica\n(read_latency_ms)"]
    end
    subgraph S["Strong stopwatch"]
        S1["WAIT for replica\n(wait_ms)"] --> S2["GET from replica\n(read_latency_ms)"]
    end
```

### 3. Why `plot.py` adds deterministic non-negative jitter

When `staleness` is `0` for all 100 strong-consistency samples, every green dot would land on the exact vertical line `x = 0` and cover each other up. In [plot.py](plot.py):

- `rng = random.Random(42)` creates a deterministic random generator so re-running `plot.py` produces the exact same visual layout.
- `jittered_x = [x + rng.uniform(0.0, 0.1) for x in st_stale]` nudges points slightly to the **right** of `x = 0`, never into negative numbers (negative staleness has no physical meaning here).
- `ax.set_xlim(left=0)` and `ax.axvline(x=0, ...)` anchor the left boundary cleanly at zero staleness.
- `matplotlib.use("Agg")` ensures the script saves `chart.png` cleanly even in headless WSL 2, SSH, or CI shells without a GUI display.

## Interpreting the chart and numbers

### How to read `chart.png` at a glance

Each dot on `chart.png` is one test read positioned by two coordinates — **left-to-right** for how old the value was (`staleness` in writes behind), and **bottom-to-top** for how long it took (`latency` in milliseconds):

```text
  Slower ^  ● (Green = Strong)
         |  ●  <-- Always on the far left (0 behind = Fresh),
         |  ●      but higher up (Slower because of WAIT)
         |
  Faster |  ●   ●    ●         ●  (Red = Eventual)
         |  ^   ^    ^         ^  <-- Near the bottom (Fast),
         |                            but spread to the right (Old/Stale)
         +----------------------------------------------------->
           0 (Fresh)   2 behind    5 behind         12 behind (Stale)
```

For example, a dot at **5 writes behind and `0.4 ms`** came from **eventual** mode (fast, stale), whereas a dot at **0 writes behind and `2.8 ms`** (nudged visually to `x ≈ 0.04` by non-negative jitter) came from **strong** mode (fresh, slower).

### Mode comparison

| Mode | Staleness behavior | Where latency comes from | User experience |
| --- | --- | --- | --- |
| **Eventual** | Up to `N` writes behind the master | Just the network round-trip to the replica | Fast reads, can see old numbers |
| **Strong (read-your-writes)** | `0` for the waiting writer (while replica is healthy and `acks >= 1`) | `WAIT` for replication + the read round-trip | Slower reads, but the writer always sees its own write |

### Reference lab observations (from the source image, not measured on this host)

In the course's single-host Docker run shown in the [lab source image](../src/6.%20Consistency%20Trade-off%20Explorer.png):

- **Red (eventual, `n = 100`):** clustered at low latency (~`0.3–2 ms`) with stale reads mostly `0–3` writes behind, one stale outlier at `x = 12` writes, and one slow latency spike near `7.9 ms`.
- **Green (strong, `n = 100`):** tightly pinned at `x ≈ 0` (zero staleness) with total latency around `0.5–4.5 ms`.

On a single-host Docker bridge, `N` stays in the single digits or low tens and latencies stay in single-digit milliseconds. Across availability zones (AZs) or regions, network round-trip time adds tens of milliseconds directly to `wait_ms`, and packet loss or load spikes can push eventual staleness `N` into the hundreds. The **shape of the trade-off** stays identical: eventual scatters horizontally (staleness) while staying low vertically (latency); strong pins vertically on `x = 0` at a higher latency floor.

### When to pick which

One question guides most real-world consistency choices: *"Is showing a slightly old number a big problem?"*

```mermaid
flowchart TD
    Q{"Is showing a slightly old number a big problem?"}
    Q -->|"No (not a big deal)"| Eventual["Pick Eventual Consistency\n(Stay fast; brief lag is harmless)"]
    Q -->|"Yes (money, stock, double-booking)"| Strong["Pick Strong Consistency\n(Pay extra latency to stay fresh)"]
```

| Choose **Eventual** when stale reads are acceptable | Choose **Strong** when stale reads break an invariant |
| --- | --- |
| Video or page view counters | Bank account balances and ledger transfers |
| Social media like counts and feeds | Inventory counts during checkout |
| Product catalogues that change rarely | Airline, train, or concert seat reservations |
| Analytics dashboards tolerating brief lag | Any workflow where two concurrent actors must agree on the latest state |

## Transfer examples

Real applications rarely apply one consistency level to the entire product — they mix **both on the same page** depending on whether staleness breaks a rule.

### E-commerce product page (sneaker drop)

- **"1,482 people viewed this today" (Eventual consistency):** Reading from a nearby replica without `WAIT` keeps the page snappy. Showing `1,480` instead of `1,482` for a few milliseconds harms nobody.
- **"Only 1 pair left in stock" at checkout (Strong consistency):** Two shoppers clicking **Buy** at the same second must not both read a stale replica saying `stock = 1` and oversell the last pair. Checkout pays the extra latency (atomic check-and-decrement on the primary or synchronous replication/consensus) to protect inventory.

### Smart parking garage app (applied design lessons)

Consider a parking app backed by a master database (writes) and a replica (background copy), with two features:

- **Monthly visits banner ("14,502 cars visited this month") → Eventual:** Exact real-time accuracy is unnecessary and not worth slowing down the home screen.
- **Reserving the last open EV charging spot (Spot #42) → Strong:** Critical state where a stale replica could let two drivers book the same spot; the driver pays extra latency (`wait_ms + read_latency_ms`) for freshness.
- **Failure handling (`acks = 0`):** If `WAIT` times out because the replica is lagging or disconnected, waiting indefinitely for the replica to catch up can hang the booking flow. Instead, fall back to reading directly from the master or return a safe retry error rather than trusting a stale replica.
- **Observable verification check:** Compare replica reads against master writes (`staleness = master_value - replica_value`) across repeated `write + WAIT + replica read` cycles, asserting `acks >= 1` and `staleness == 0` when healthy, plus a timeout test verifying the app never serves stale spot availability when `acks == 0`.

## Troubleshooting, security, limitations, and cleanup

### Common issues

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Error communicating with Redis ... Connection refused` | Docker containers are not running, or host ports `6379`/`6380` are mapped differently. | Run `docker compose up -d` and `docker compose ps`, or override ports via environment variables in `.env.example`. |
| `Warning: ... fewer than 1 replica ack(s) before WAIT timed out` | Replica is stopped, disconnected, or lagging past `--wait-timeout-ms`. | Check `docker exec redis-replica redis-cli ROLE` and `docker compose logs redis-replica`. |
| `Max staleness observed: 0` in `measure_eventual.py` | You ran `--mode sequential` with a non-zero `--delay-ms`, or the host replicated faster than a single loop iteration. | Run the default `--mode concurrent` (or `--mode sequential --delay-ms 0`) to race writes against reads. |
| `pip install matplotlib==3.8.2` fails to compile on Python 3.13/3.14 | `matplotlib 3.8.2` predates Python 3.13/3.14 wheels. | Install with `pip install -r requirements.txt` instead. |
| `Error loading CSV results` in `plot.py` | `measure_eventual.py` or `measure_strong.py` has not been run yet in the current directory. | Run both measurement scripts first, or pass `--eventual` and `--strong` paths explicitly. |

### Operational and security notes

- `docker-compose.yml` intentionally starts Redis without authentication and binds ports `6379` and `6380` for local classroom experimentation only. Do not deploy this configuration on a shared or public network; bind to `127.0.0.1:6379:6379` and require passwords/TLS in any non-local environment.
- Remember Redis `WAIT`'s exact guarantee: it confirms that `N` replicas received the write command stream, which gives read-your-writes against that replica when `acks >= 1`. It does **not** make Redis a consensus store like Raft/Paxos — if the master crashes and failover promotes a lagging replica, acknowledged writes can still be lost unless persistence and failover rules are configured accordingly.

### Known limitations on this host

- **Live Docker Compose Redis run is pending:** Neither Docker Engine nor `redis-server` was installed on this Windows host or its WSL 2 environment during lab creation. Therefore `results_eventual.csv`, `results_strong.csv`, and `chart.png` are intentionally not committed with simulated numbers.
- **What is verified:** Every file, CLI option, CSV schema, `WAIT` acknowledgment and timeout failure path, unreachable-node failure path, and PNG generation via `matplotlib` passed under `verify.py`'s local TCP RESP2 harness (recorded in [verification.md](verification.md)).

### Cleanup

```bash
# Stop and remove the Redis containers and the labnet Docker network
docker compose down
```

```powershell
# PowerShell — remove generated local outputs and virtual environment (optional)
Remove-Item -Force -ErrorAction SilentlyContinue results_eventual.csv, results_strong.csv, chart.png
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue .venv
```

```bash
# Bash — remove generated local outputs and virtual environment (optional)
rm -f results_eventual.csv results_strong.csv chart.png
rm -rf .venv
```

## What you learned

- **Strong consistency removed staleness by adding latency; eventual consistency removed latency by allowing staleness.**
- Asynchronous replication keeps writes and replica reads fast, creating a **divergence window** where replicas temporarily serve stale values.
- Redis `WAIT 1 1000` turns a write+read workflow into **read-your-writes** consistency for the waiting client at the cost of waiting for a replica acknowledgment — and if the replica lags past the timeout, `WAIT` returns `0` so your code must still check `acks`.
- Measuring consistency honestly requires plotting **end-to-end latency** (`WAIT + read` for strong mode, not just the final `GET`) alongside staleness.
