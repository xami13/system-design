# Simulating Failure Models

[Lab source image](../src/7.%20Simulating%20Failure%20Models.png) | [Failure log](FAILURE_LOG.md) | [Verification results](verification.md)

On a single laptop, a program either works or crashes loudly. In a distributed system — where your app talks to other machines across a network — things break in **three distinct ways**: a server **dies completely (crash)**, the network **drops some messages (omission)**, or a server **replies too slowly (temporal delay)**.

Think of calling three kitchen stations over an intercom to check if orders are ready:

- **Crash:** Station 1's intercom is unplugged. You hear a click and dead air immediately — nobody is there to answer, and redialing five times with long pauses just wastes time.
- **Omission:** Station 2 is busy and healthy, but static drops half your calls mid-ring. Hanging up and redialing right away gets straight through.
- **Temporal (delay):** Station 3 picks up every time, puts you on hold for 2 seconds, and then answers — while your patience runs out at 1.5 seconds. Redialing with the same 1.5-second patience fails every single time and just makes Station 3's hold queue even longer.

Where that analogy breaks down: in real networked software, your client **cannot see inside the remote server**. It only observes **wire symptoms** (an immediate reset, a refused port, or silence until a timer expires) and must infer the failure cause — while respecting **idempotency** (never blindly retrying non-idempotent writes like charging a credit card twice) and avoiding **retry storms** when thousands of clients retry at once.

This lab builds a 3-node Node.js HTTP service behind **Toxiproxy**, injects all three failure types, records exact wire signatures in [FAILURE_LOG.md](FAILURE_LOG.md), and empirically benchmarks five retry policies so you can see which policy helps and which makes each failure worse.

## Objective, deliverable, and acceptance criteria

**Objectives (from the lab image):**

1. Inject **crash**, **omission**, and **temporal** failures using `toxiproxy` (and container/process kill for crash).
2. Observe how each failure surfaces in client logs (error code, round-trip time, and `ok/total` rate).
3. Match each failure to the right **retry policy**: no retry, bounded retry + timeout, fast retry without backoff, retry with exponential backoff, and retry with longer timeout.

**Deliverable:**

[FAILURE_LOG.md](FAILURE_LOG.md) showing:

1. **Crash failure:** what the client sees when `node-1` is killed.
2. **Omission failure:** what the client sees when `node-2`'s proxy drops ~50% of calls.
3. **Temporal failure:** what the client sees when `node-3` is delayed by `2000 ms` past a `1500 ms` client timeout.
4. **Retry table:** which retry policy helps for each failure and which one makes it worse.

**Acceptance criteria:**

| Criterion | How it is checked |
| --- | --- |
| 5-service Docker Compose topology (`node-1`, `node-2`, `node-3`, `toxiproxy`, `client`) on bridge network `labnet` with `toxiproxy.json` mapping `30001..30003` -> `node-1..3:3000` and Admin API on `8474:8474` | `test_01_files_config_and_syntax` in [verify.js](verify.js) + `docker compose ps` on a Docker host |
| Baseline run succeeds `20/20 ok (100.0%)` on all 3 nodes with low RTT | `test_02_baseline_healthy_cluster` |
| Crash failure (`node-1` killed) surfaces as `0/20 ok (0.0%)` with fast `err=ECONNRESET` while `node-2` and `node-3` remain `20/20`, and recovers on restart | `test_03_failure_1_crash_and_recovery` |
| Omission failure (`node-2` listener toggled off/on every `600 ms`) surfaces as `~10/20 ok (~50%)` with fast `err=ECONNREFUSED` while peers remain `20/20`, and recovers when re-enabled | `test_04_failure_2_omission_and_recovery` |
| Temporal failure (`latency: 2000` toxic on `node-3`) surfaces as `0/20 ok (0.0%)` with `err=timeout` at `~1500 ms` (no double-counting to `0/40`), rejects duplicate toxic names with HTTP `409`, and recovers on `DELETE` | `test_05_failure_3_temporal_and_recovery` |
| Failure handling and retry policy matrix confirm which policies help vs. hurt each failure mode | `test_06_unreachable_proxy_fails_cleanly` and `test_07_retry_policy_matrix_experiment` ([retry-experiment.js](retry-experiment.js)) |

> **Environment note:** Docker Engine and `toxiproxy-server` were not installed on the build host, so live Docker Compose runs have not been executed on this machine yet. All code, failure injections, recovery resets, and 5-policy retry benchmarks were verified locally using real `server.js` and `client.js` processes through a Toxiproxy-API-compatible TCP proxy (`node verify.js`; see [verification.md](verification.md)). Run `node verify.js --live` on any Docker host to execute the exact same verification against Shopify's Toxiproxy container.

## Starting from zero

Every technical term used in this lab, defined plainly before you need it:

- **Client and Server:** The **client** (`client.js`) is the program that sends a question (`GET /ping` — *"Are you alive?"*). The **server** (`server.js`, run three times as `node-1`, `node-2`, and `node-3`) is the program that answers (`200 OK`).
- **Distributed system:** Multiple independent server processes communicating over a network to act as one service.
- **Partial failure:** One part of the system breaks while other parts stay healthy — here, `node-1` dies while `node-2` and `node-3` keep returning `200 OK`.
- **Port:** Think of each container (`node-1`, `toxiproxy`) as an **office building** and a port number (`3000`, `30001`, `8474`) as a **room number** where a specific program listens. *(Analogy limit: unlike a physical doorway that lets one person through at a time, one TCP port handles many simultaneous connections because the OS tracks each caller's IP and return port separately.)*
- **Data plane vs. Control plane:** In this lab, ports `30001..30003` form the **data plane** (carrying normal app traffic inside `labnet`), while port `8474` is the **control plane** (carrying admin fault-injection commands from your host). Keeping them separate prevents normal users from ever reaching admin controls.
- **Baseline:** A healthy measurement run (`20/20 ok`, ~5–7 ms RTT) recorded *before* injecting any faults — and restored between experiments — so you have a benchmark proving your injected fault (not a pre-existing misconfiguration) caused the observed errors.
- **TCP (Transmission Control Protocol):** The reliable byte-stream transport layer underneath HTTP. Before sending an HTTP request, a client opens a TCP connection with a handshake starting with a `SYN` (synchronize) packet.
- **HTTP (Hypertext Transfer Protocol):** The request/response protocol used here (`GET /ping` -> `200 OK` with JSON).
- **Proxy (TCP proxy):** A middleman server — like a **test mailroom** — that accepts a client's TCP connection on one port and forwards every byte to an **upstream** (real backend) server. Injecting faults in the proxy keeps `server.js` clean and production-like, lets you toggle failures live without rebuilding servers, and models real network-level drops that server-side sleeps cannot reproduce.
- **Toxiproxy:** An open-source TCP proxy built by Shopify specifically for fault-injection testing. You point your client at Toxiproxy, then send HTTP requests to Toxiproxy's **Admin API** (port `8474`) to add or remove faults live — without touching or restarting your app servers.
- **Toxic:** A fault rule attached to a Toxiproxy listener at runtime (for example, `latency` to delay bytes by `2000 ms`, or `reset_peer` to abruptly reset connections).
- **Listener toggle (`enabled: false`):** Switching a Toxiproxy listener off via `POST /proxies/<name>`. Toxiproxy stops listening on that port, so new TCP `SYN` packets are immediately rejected by the OS kernel.
- **RTT (Round-Trip Time):** Total elapsed time (in milliseconds) measured by the client from starting `GET /ping` until receiving the complete response or error.
- **`ECONNRESET` (Connection Reset by Peer):** A TCP connection was already opened, and the other side (or the proxy, after failing to reach a dead upstream) forcibly tore it down with a TCP `RST` (reset) packet before a full HTTP reply arrived.
- **`ECONNREFUSED` (Connection Refused):** No process is listening on the target IP and port; the OS kernel rejects the opening `SYN` packet immediately with a `RST`.
- **Timeout (`err=timeout`):** A client-side safety deadline (`TIMEOUT_MS=1500`). If no complete response arrives before the clock hits `1500 ms`, the client gives up and destroys the socket so it does not hang forever.
- **`SIGKILL` / exit code `137`:** An immediate, uncatchable operating-system process termination (`docker compose kill` sends `SIGKILL` = signal `9`; Unix reports `128 + 9 = 137`). The server gets zero chance to send a goodbye message.
- **Retry policy:** Rules deciding whether a failed request should be tried again, how many times, how long to wait between tries (**backoff**), and what per-attempt **timeout** to use.
- **Exponential backoff:** Doubling the wait time after each failed attempt (for example, `500 ms`, then `1000 ms`, then `2000 ms` — or `1.5 s`, `3 s`, `6 s`). Great for letting an overloaded server breathe; terrible when a node is permanently dead or consistently slower than your timeout.
- **SLA (Service Level Agreement) / latency budget:** The maximum end-to-end wait time your caller or user experience allows before a request counts as failed or too slow.
- **Idempotency:** A property where running an operation multiple times has the exact same final effect as running it once — like pressing an **elevator button** (safe to retry, e.g., read-only `GET /ping`) versus dropping coins into a **vending machine** (non-idempotent write, e.g., `POST /pay`, which charges you again unless protected by an **idempotency key** stored atomically on the server). *(Analogy limit: even idempotent reads consume server CPU and connections on retry, so you still need a capped retry budget.)*
- **Docker Compose & bridge network (`labnet`):** Docker packages each program inside its own isolated Linux container; Docker Compose starts all 5 containers together from `docker-compose.yml` on a private virtual network (`labnet`) where containers find each other by service name (`toxiproxy`, `node-1`, `node-2`, `node-3`).

## The three failure models

In distributed systems theory and production operations, most network/node faults fall into three buckets:

```mermaid
flowchart LR
    Client["Client (/ping loop)"] --> Proxy["Toxiproxy (fault injector)"]

    Proxy -->|"1. Crash: node-1 killed"| N1["node-1 (dead, exit 137)"]
    Proxy -->|"2. Omission: listener toggled off/on"| N2["node-2 (alive, ~50% blocked)"]
    Proxy -->|"3. Temporal: +2000ms latency toxic"| N3["node-3 (alive, slow)"]
```

Each failure produces a **different wire signature** on the client:

| Failure model | Server state | Lab injection | Client wire signature | Why it is tricky |
| --- | --- | --- | --- | --- |
| **Crash** | Dead process | `docker compose kill node-1` | `err=ECONNRESET` (`0/20`, fast) | A dead process never sends an "I crashed" notice; the proxy discovers it only when forwarding fails |
| **Omission** | Alive | Toggle `node-2` proxy `enabled: false/true` every `600 ms` | `err=ECONNREFUSED` (`~10/20`, fast) | Half of requests look completely normal, masking intermittent packet/connection loss unless measured |
| **Temporal** | Alive, slow | `POST /proxies/node-3/toxics` (`latency: 2000`) | `err=timeout` (`0/20`, `~1500 ms`) | Client cannot tell from silence alone whether `node-3` is dead, partitioned, or replying `500 ms` too late |

*Quick memory hook:* **Omission** = messages **omitted/dropped** (flaky link); **Temporal** = **time/tempo** (the clock runs out before a slow reply arrives).

## Architecture, topology, and files

The client **never** connects directly to `node-1`, `node-2`, or `node-3`. All traffic goes through `toxiproxy` on `labnet`, while you control faults from your host terminal via port `8474`.

```mermaid
flowchart LR
    subgraph Host["Host machine"]
        CLI["Terminal / curl / verify.js"]
    end

    subgraph LabNet["Docker bridge network (labnet)"]
        Client["client (node /app/client.js)"]
        subgraph TP["toxiproxy (ghcr.io/shopify/toxiproxy:2.9.0)"]
            Admin["Admin API (:8474)"]
            L1["Listener node-1 (:30001)"]
            L2["Listener node-2 (:30002)"]
            L3["Listener node-3 (:30003)"]
        end
        N1["node-1 (server.js 1 3000)"]
        N2["node-2 (server.js 2 3000)"]
        N3["node-3 (server.js 3 3000)"]
    end

    CLI -->|"HTTP POST/DELETE :8474"| Admin
    Client -->|"GET /ping -> toxiproxy:30001"| L1
    Client -->|"GET /ping -> toxiproxy:30002"| L2
    Client -->|"GET /ping -> toxiproxy:30003"| L3
    L1 -->|"TCP -> node-1:3000"| N1
    L2 -->|"TCP -> node-2:3000"| N2
    L3 -->|"TCP -> node-3:3000"| N3
```

### Port map

| Listener / service | Where the client or operator reaches it | Forwards to | Scope note |
| --- | --- | --- | --- |
| `node-1` listener | `toxiproxy:30001` | `node-1:3000` | Inside `labnet` only (not published to host) |
| `node-2` listener | `toxiproxy:30002` | `node-2:3000` | Inside `labnet` only (not published to host) |
| `node-3` listener | `toxiproxy:30003` | `node-3:3000` | Inside `labnet` only (not published to host) |
| Toxiproxy Admin API | `http://127.0.0.1:8474` | `toxiproxy:8474` | Published to host via `"8474:8474"` in `docker-compose.yml` |

*(Accuracy note on the source image's Section 3.1 table: its middle column header says "Exposed on host", while the caption immediately beneath clarifies that only `8474` is exposed on the host and `30001..30003` are reached from inside the `client` container on `labnet`.)*

### Folder layout

```text
7. Simulating Failure Models/
├── README.md            # This guide (concepts, diagrams, runbooks, takeaways)
├── FAILURE_LOG.md       # Deliverable: observed failure log + 5-policy retry matrix
├── verification.md      # Dated verification evidence and Docker reproduction steps
├── docker-compose.yml   # 3 Node.js app nodes + Toxiproxy + client on bridge network labnet
├── toxiproxy.json       # Static proxy listener definitions (30001..30003 -> node-1..3:3000)
├── package.json         # Lab metadata and npm scripts (zero external dependencies)
├── server.js            # Minimal HTTP server returning { node, pid, path, served_at }
├── client.js            # 20-round concurrent probe client with per-call timeout and summary
├── retry-experiment.js  # Empirical benchmark of all 5 retry policies across all 3 failure types
└── verify.js            # Automated test suite (local TCP harness + --live Docker Compose mode)
```

## How each failure plays out on the wire

### Baseline (healthy)

All three nodes respond with `200 OK` in a few milliseconds (`4.6–4.8 ms` avg locally; `~7 ms` avg in Docker).

```mermaid
sequenceDiagram
    participant C as client
    participant T as toxiproxy (:30001..30003)
    participant N as node-1 / 2 / 3 (:3000)

    C->>T: GET /ping
    T->>N: GET /ping
    N-->>T: 200 OK ({node, pid, path, served_at})
    T-->>C: 200 OK (rtt ~4-12 ms)
```

### Failure 1: Crash (`node-1` killed)

When `node-1` is killed (`SIGKILL`, exit `137`), `toxiproxy:30001` is **still open**. It accepts the client's TCP connection, tries to open an upstream socket to `node-1:3000`, gets a kernel rejection, and immediately resets the client socket.

```mermaid
sequenceDiagram
    participant C as client
    participant T as toxiproxy (:30001)
    participant N as node-1 (dead)

    C->>T: TCP connect + GET /ping
    T->>N: TCP SYN (dial node-1:3000)
    N--xT: TCP RST / unreachable
    T--xC: TCP RST -> ECONNRESET (fast: ~3 ms local, ~50 ms Docker)
```

**Why you see `ECONNRESET` instead of `ECONNREFUSED`:** Picture calling a hotel front desk (`toxiproxy:30001`) to reach Room 3000 (`node-1:3000`). The front desk *picks up your call* (TCP handshake succeeds), dials Room 3000, gets rejected, and then abruptly hangs up on you (`ECONNRESET`). By contrast, when the front desk itself locks its own door (`enabled: false` in Failure 2), you get `ECONNREFUSED` immediately on the opening `SYN`. Behind a healthy Layer-4 proxy, a dead backend surfaces as `ECONNRESET` (whereas an HTTP Layer-7 reverse proxy typically translates it to `502 Bad Gateway`).

### Failure 2: Omission (`node-2` listener toggled off/on)

The lab toggles `node-2`'s Toxiproxy listener between `enabled: false` and `enabled: true` every `600 ms`. While disabled, Toxiproxy closes port `30002` completely, so new connections are refused immediately by the kernel before any bytes reach `node-2`.

```mermaid
sequenceDiagram
    participant C as client
    participant T as toxiproxy (:30002)
    participant N as node-2 (alive)

    Note over T: Window A — enabled: false (listener closed)
    C->>T: TCP SYN to :30002
    T--xC: TCP RST -> ECONNREFUSED (rtt ~1.5-7 ms)

    Note over T: Window B — enabled: true (listener open)
    C->>T: GET /ping
    T->>N: GET /ping
    N-->>T: 200 OK
    T-->>C: 200 OK (rtt ~4-8 ms)
```

**Clarifying a small discrepancy in the source image:** Section 1.2, Section 7's *Expected* line, Section 9's table, and the Conclusion all correctly report **`ECONNREFUSED`** when toggling `enabled: false`. Section 7's opening prose and 7.1 diagram mention `ECONNRESET` / `RST fires`, which is what you see if you instead use Toxiproxy's `reset_peer` toxic (`toxicity: 0.5`) on an accepted socket — or if a connection was already open when the listener closed. Both are fast (~1–12 ms) partial-failure signatures; [retry-experiment.js](retry-experiment.js) tests both mechanisms directly!

### Failure 3: Temporal delay (`2000 ms` latency toxic on `node-3`)

`node-3` is healthy and sends a valid `200 OK`, but the `latency: 2000` toxic delays delivery past `client.js`'s `1500 ms` deadline. The client cancels the request `500 ms` before the reply arrives.

```mermaid
sequenceDiagram
    participant C as client (timeout = 1500 ms)
    participant T as toxiproxy (:30003, +2000 ms)
    participant N as node-3 (alive)

    C->>T: GET /ping
    T->>N: GET /ping (delayed 2000 ms total)
    Note over C: 1500 ms elapses -> timeout fires
    C--xT: req.destroy() (FAIL err=timeout, rtt ~1509 ms)
    Note over T,N: ~500 ms later...
    N-->>T: 200 OK (arrives too late; client socket already closed)
```

Notice the hidden danger of temporal failures in production — like ordering a 2-minute latte when your train leaves in 1.5 minutes, walking out empty-handed, and leaving the barista to finish an unwanted drink: **the server still did the work** even though the client timed out! If the client blindly retries a slow server 3 times with the same short timeout, the server burns 3× the CPU while the user still gets an error. Worse, on a **non-idempotent write** (such as `POST /pay` finishing `500 ms` *after* the client's `1500 ms` timeout), retrying with a longer timeout *without* an idempotency key causes the database to record **duplicate orders or double charges**.

## Matching retry policies to failure causes

Use the wire signature and underlying cause — not guesswork — to choose a retry policy:

```mermaid
flowchart TD
    Fail["Request failed"] --> Sig{"What is the wire signature?"}

    Sig -->|"timeout at deadline (~1500 ms)"| Slow["Temporal failure (slow server)"]
    Slow --> SLA{"Does SLA allow a longer timeout?"}
    SLA -->|"Yes"| Long["Retry with longer timeout (gives server room to finish)"]
    SLA -->|"No"| FailFast["No retry / fail fast (do not pile load on slow server)"]

    Sig -->|"Fast ECONNRESET / ECONNREFUSED"| Pattern{"All calls failing or intermittent?"}
    Pattern -->|"100% failing (node dead)"| Known{"Known dead or unknown state?"}
    Known -->|"Known dead"| NoRetry["No retry (surface fast error immediately)"]
    Known -->|"Unknown (could be restart)"| Bounded["Bounded retry + timeout (cap attempts & total wait)"]

    Pattern -->|"Intermittent (~50% flaky)"| Burst{"Independent drop or multi-hundred-ms burst?"}
    Burst -->|"Independent random drop"| Fast["Fast retry, no backoff (small cap; idempotent ops only)"]
    Burst -->|"Correlated burst / congestion"| Backoff["Bounded backoff + jitter (span burst without retry storm)"]
```

### Five-policy comparison (verified in `FAILURE_LOG.md`)

| Policy | Crash (dead node) | Omission (random 50% drops) | Omission (600 ms burst toggle) | Temporal (`2000 ms` delay vs `1500 ms` timeout) |
| --- | --- | --- | --- | --- |
| **No retry** | **Fastest (`2.3 ms` local / `~50 ms` Docker):** surfaces dead node immediately | `37.5%` ok (leaves ~50% user errors) | `0%` ok | **Fast explicit error (`~1.5 s`):** user knows quickly |
| **Bounded retry + timeout** | **Principled default** when state is unknown: caps wait (`<= 3 × 1.5 s` + small pauses) | `83.3%` ok, adds unnecessary pause (`165.6 ms` avg) | Depends on pause vs. burst length | Fails 3× (`~4.95 s` wasted): hits same `1.5 s` wall |
| **Fast retry, no backoff** | Fast wall time (`2.3 ms`), wastes 2 extra connects | **Best for random drops:** `91.7%` ok in `1.3 ms` avg | **Fails (`0%`):** all 3 tries finish in `1.3 ms` inside the `600 ms` blackout | Fails 3× (`~4.53 s` wasted): still too short |
| **Retry with exponential backoff** | **Worse:** wastes `1.5 s` locally (`~10.6 s` with 1.5 s/3 s/6 s delays) on a dead node | Works (`83.3%`), unnecessarily slow (`552 ms` avg) | **Recovers (`100%`):** 3rd attempt lands after `600 ms` window reopens | **Worst waste (`~6.04 s`):** backoff cannot speed up a slow server |
| **Retry with longer timeout** | Same fast reset if node is truly dead | Works (`91.7%`), longer timeout unnecessary | Same as fast retry if backoff is `0 ms` | **Best if SLA allows:** `100%` ok in `~3.52 s` (`1.5 s` + `2.0 s`) |

**Key nuance discovered by testing (independent drops vs. burst blackouts):** Think of independent 50% random drops like flipping a fair coin up to 3 times to land at least one Heads: the chance of failing all 3 tries drops to `0.5³ = 12.5%`, lifting success from `50%` to **`87.5%`** (measured **`91.7%`** in `1.3 ms` against `reset_peer` `toxicity: 0.5`). By contrast, the lab's `600 ms` listener toggle (`enabled: false`) is a *correlated `600 ms` burst outage* — all 3 instant retries finish in `1.3 ms` while the port is still closed (**`0%`** success), whereas backoff spanning past `600 ms` (`500 ms + 1000 ms`) lands after the port reopens and recovers **`100%`**. That reinforces the core lesson: **match the retry policy to the actual failure mechanism**.

## Setup, run, and verification commands

### Option A: Local Node.js verification (works without Docker)

Prerequisites: **Node.js 20+** (verified on Node.js v24.19.0; no `npm install` needed).

Run from `.LAB/7. Simulating Failure Models`:

```powershell
# Run the full automated verification suite (static checks, Baseline, Crash, Omission,
# Temporal, recovery resets, unreachable-proxy test, and 5-policy retry matrix)
node verify.js

# Run only the 5-policy retry benchmark with a readable table
node retry-experiment.js
```

Expected result: `ALL 7/7 LOCAL VERIFICATION CHECKS PASSED.` and a formatted retry benchmark table.

### Option B: Full Docker Compose + Shopify Toxiproxy runbook

Prerequisites: **Docker Desktop / Docker Engine** with `docker compose`, plus `curl`.

Run from `.LAB/7. Simulating Failure Models`:

#### 1. Start the cluster (Baseline)

```bash
docker compose up -d --build
docker compose logs -f client
```

Expected: all 5 containers (`node-1`, `node-2`, `node-3`, `toxiproxy`, `client`) start on `labnet`, and `client` finishes with `20/20 ok (100.0%)` for all three nodes.

#### 2. Failure 1 — Crash (`node-1`)

```bash
docker compose kill node-1
docker compose restart client
docker compose logs client | grep -E "=== summary|node-[0-9]:"
```

Expected: `node-1: 0/20 ok (0.0%)` with fast `err=ECONNRESET`; `node-2` and `node-3` remain `20/20 ok (100.0%)`.

Reset:

```bash
docker compose start node-1
docker compose restart client
```

#### 3. Failure 2 — Omission (`node-2`)

Bash / WSL / macOS / Linux:

```bash
(for i in $(seq 1 5); do
  curl -s -X POST http://127.0.0.1:8474/proxies/node-2 \
    -H "Content-Type: application/json" \
    -d '{"name":"node-2","listen":"0.0.0.0:30002","upstream":"node-2:3000","enabled":false}' > /dev/null
  sleep 0.6
  curl -s -X POST http://127.0.0.1:8474/proxies/node-2 \
    -H "Content-Type: application/json" \
    -d '{"name":"node-2","listen":"0.0.0.0:30002","upstream":"node-2:3000","enabled":true}' > /dev/null
  sleep 0.6
done) &
sleep 0.5
docker compose restart client
wait
docker compose logs client | grep -E "=== summary|node-[0-9]:"
```

Expected: `node-2: ~10/20 ok (~50.0%)` with fast `err=ECONNREFUSED`; `node-1` and `node-3` stay `20/20 ok`.

Reset (ensure `node-2` is left enabled):

```bash
curl -s -X POST http://127.0.0.1:8474/proxies/node-2 \
  -H "Content-Type: application/json" \
  -d '{"name":"node-2","listen":"0.0.0.0:30002","upstream":"node-2:3000","enabled":true}' > /dev/null
docker compose restart client
```

#### 4. Failure 3 — Temporal delay (`node-3`)

```bash
curl -s -X POST http://127.0.0.1:8474/proxies/node-3/toxics \
  -H "Content-Type: application/json" \
  -d '{"type":"latency","attributes":{"latency":2000},"name":"slow-down"}'
docker compose restart client
docker compose logs client | grep -E "=== summary|node-[0-9]:"
```

Expected: `node-3: 0/20 ok (0.0%)` with `err=timeout` and `fail_avg_rtt ≈ 1500 ms`; `node-1` and `node-2` stay `20/20 ok`.

Reset:

```bash
curl -s -X DELETE http://127.0.0.1:8474/proxies/node-3/toxics/slow-down
docker compose restart client
```

#### 5. Automated live Docker verification & cleanup

```bash
# Run all 4 stages automatically against live Docker Compose + Toxiproxy
node verify.js --live

# Stop and remove containers + labnet network
docker compose down
```

## End-to-end walkthrough and key code decisions

Tracing one round of `client.js` through the real files:

1. **Startup ([docker-compose.yml](docker-compose.yml) + [toxiproxy.json](toxiproxy.json)):** `node-1`, `node-2`, and `node-3` each run `server.js <id> 3000`. Docker healthchecks hit `http://127.0.0.1:3000/ping` inside each container. Once all three report healthy and `toxiproxy` has started with `toxiproxy.json`, `client` runs `client.js`. *(Note: the source notes say app nodes wait for each other, but in `docker-compose.yml` only `client` has `depends_on`; `node-1..3` start in parallel.)*
2. **Round execution ([client.js](client.js)):** `callOne(target)` sends `GET /ping` to `PROXY_HOST:30001..30003` concurrently using `Promise.all(TARGETS.map(callOne))` for `ROUNDS` (default `20`) rounds with `ROUND_DELAY_MS` (default `250 ms`) between rounds.
3. **Server handling ([server.js](server.js)):** Each node replies `200 OK` with JSON `{ node, pid, path, served_at }` and logs `[node-<id> pid=<pid>] GET /ping in <ms>ms`.
4. **Summary ([client.js](client.js)):** `summarize(arr)` computes `avg` and `max` RTT separately for `ok_rtts` and `fail_rtts`, printing one summary line per node.

### Three intentional engineering fixes in `client.js`

1. **Preventing timeout double-counting (`settled` guard):** In Node.js, calling `req.destroy()` inside `req.on("timeout")` fires a trailing `req.on("error")` event (`ECONNRESET` / `socket hang up`). Without a `settled` boolean guard, every timed-out call increments `stats[target.name].fail` **twice** — which is why Section 8.1's screenshot in the source image literally displayed `node-3: 0/40 ok (0.0%)` for a 20-round run! Adding `let settled = false` ensures each round is counted exactly once (`0/20 ok`).
2. **Disabling HTTP keep-alive (`agent: false`):** Node.js 19+ enables `keepAlive: true` on `http.globalAgent` by default. Using `agent: false` opens a fresh TCP connection per call so (a) toggling a Toxiproxy listener to `enabled: false` consistently produces `ECONNREFUSED` on every disabled round, and (b) `client.js` exits immediately after printing `=== summary ===` rather than waiting for idle keep-alive sockets to close.
3. **Configurable proxy host and ports via env vars:** `PROXY_HOST` defaults to `"toxiproxy"` and ports default to `30001..30003` (zero change needed for Docker Compose), while local verification and `retry-experiment.js` can override `PROXY_HOST=127.0.0.1` and ephemeral loopback ports without modifying `client.js`.

## Troubleshooting, security, and operational notes

- **HTTP `409` (`{"error":"toxic already exists","status":409}`):** Adding `slow-down` a second time without deleting it first returns `409` (also visible in Section 8.1 of the source image). Delete it with `DELETE http://127.0.0.1:8474/proxies/node-3/toxics/slow-down` before re-adding.
- **Stuck in failed state between runs:** Always run the reset step (`docker compose start node-1`, re-enable `node-2`, delete `slow-down` on `node-3`) so previous faults do not pollute the next experiment.
- **Security boundary:** Never expose Toxiproxy's Admin API (`8474`) on a public network interface (`0.0.0.0` outside local dev) — it has no built-in authentication and allows anyone who can reach it to drop or blackhole traffic. In this lab it is strictly for local fault-injection testing and binds to loopback (`127.0.0.1`) in local mode.
- **Production retry safety:**
  - Only retry **idempotent** operations (or pair retries with an idempotency key checked atomically by the server).
  - Always cap retry attempts (**retry budget**) and add **jitter** (randomness) to backoff delays so thousands of clients do not retry in lockstep and create a **retry storm (thundering herd)** that keeps a struggling backend down.
  - Pair retries with a **circuit breaker** when a node stays crashed, so callers fail fast without probing a dead dependency on every request.

## Verification summary and limitations

- **Verified locally (November 28, 2026, Windows, Node.js v24.19.0):** All **7/7** tests in `node verify.js` passed against real `server.js` and `client.js` processes and a local Toxiproxy-API-compatible TCP proxy, including Baseline, Crash, Omission, Temporal, recovery resets, duplicate-toxic `409`, unreachable-proxy negative check, and all 5 retry policies. Full numbers are recorded in [FAILURE_LOG.md](FAILURE_LOG.md) and [verification.md](verification.md).
- **Remaining limitation (component verification vs. full-stack integration):** Live Docker Compose + `ghcr.io/shopify/toxiproxy:2.9.0` has not yet been executed on this host because Docker Engine is not installed. Passing `7/7` locally verifies the real `server.js`/`client.js` logic and TCP failure mechanics (like tasting a cake in the kitchen), **not** the full containerized stack (actually running the delivery truck). Concrete container-layer risks that remain unverified until `docker compose up -d --build && node verify.js --live` runs on a Docker host include volume mount paths, `client` startup timing against `toxiproxy` (`depends_on` uses `service_started` rather than a proxy healthcheck), Alpine `wget` healthchecks, and container bridge DNS latency (`~50 ms` crash RTT in Docker vs. `1–6 ms` on local loopback).

## Key takeaways

1. **Partial failures have distinct wire signatures:** Crash behind a proxy surfaces as fast `ECONNRESET` (`0%` ok), disabled-listener omission as fast `ECONNREFUSED` (~50% ok), and temporal delay as `timeout` right at your client deadline (`0%` ok).
2. **A slow node is harder than a dead node:** Dead nodes fail fast; slow nodes burn your full timeout budget, hide whether work succeeded on the server, and collapse under blind retries.
3. **Match the retry policy to the cause:** No retry (or short bounded retry + circuit breaker) for crashes; fast capped retry for random transient drops (and jittered backoff for burst outages); longer timeout (if SLA allows) or fail-fast for consistently slow servers.
4. **Always guard client error/timeout accounting:** In event-driven runtimes like Node.js, destroying a timed-out request emits a follow-up error event — guard completion with a `settled` flag so metrics stay accurate.

## Transfer exercise

Apply what you learned to an **e-commerce checkout API** that makes three downstream HTTP calls (each with a `1000 ms` timeout and a `2500 ms` total checkout SLA):

1. **Inventory Service** returns `ECONNRESET` in `15 ms` on 100% of calls after a bad deploy crashes its pods.
2. **Shipping Rate Service** fails `ECONNREFUSED` on ~30% of calls in `5 ms` during a rolling router blip; requests are read-only `GET /rates`.
3. **Fraud Scoring Service** accepts every `POST /score` request but consistently takes `1400 ms` during a peak traffic spike.

For each dependency, decide:

- Which failure model is happening, and what confirms it in the logs?
- Which retry policy (timeout, max attempts, backoff) fits within the `2500 ms` checkout SLA — and which policy would make the incident worse?
- Where do you need **idempotency** or a **circuit breaker** before enabling retries?

### Transferable design decisions (checkout reference)

| Dependency | Failure model | Policy that fits the `2500 ms` SLA | Guardrail & why |
| --- | --- | --- | --- |
| **Inventory (`GET /stock`)** | **Crash** (`100%` fast `ECONNRESET` in `15 ms`) | **No retry** — fail fast instead of wasting latency on crashed pods | Add a **circuit breaker** to stop probing dead pods until rollback/recovery; read-only `GET` needs no idempotency key |
| **Shipping (`GET /rates`)** | **Omission** (random `~30%` `ECONNREFUSED` in `5 ms`) | **Fast retry, no backoff** (capped at 3 tries) — lifts success from `70%` to `97.3%` (`1 - 0.3³`) in `< 15 ms` | Read-only `GET` is naturally idempotent; cap attempts so a prolonged switch outage cannot spin endlessly |
| **Fraud (`POST /score`)** | **Temporal** (alive, consistently `1400 ms` > `1000 ms` timeout) | **Longer timeout** (`1800–2000 ms`, finishing in `1400 ms` inside the `2500 ms` SLA) — or fail fast if SLA is tighter | **Requires an atomic idempotency key** before enabling retries: `POST /score` writes a record, so retrying after a `1000 ms` timeout risks creating duplicate fraud records when Attempt 1 finishes `400 ms` late |
