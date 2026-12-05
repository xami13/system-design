# Distributed Systems Decision Record

Source: [8. Integration - Failure & Consistency Summary.png](../src/8.%20Integration%20-%20Failure%20%26%20Consistency%20Summary.png) | [Lab guide](README.md) | [Verification record](verification.md)

This one-page engineering reference integrates the three hands-on experiments from this module into a single decision cheat-sheet covering **protocol choice**, **failure-mode retry policies**, and **consistency vs. latency trade-offs**.

## Evidence provenance and module mapping

The course module labels the three input labs **L1, L2, and L3**. In this repository they map to **Labs 5, 7, and 6**:

| Module label | Repository lab | Evidence status | Artifacts referenced |
| --- | --- | --- | --- |
| **L1** (Lab 01: RPC vs. REST) | [Lab 5 — gRPC vs. REST in Practice](../5.%20gRPC%20vs.%20REST%20in%20Practice/README.md) | Live local WSL 2 benchmarks executed (`wrk`/`ghz`, 3 runs each, Nov 15, 2026) | [verification.md](../5.%20gRPC%20vs.%20REST%20in%20Practice/verification.md), [measure-size.js](../5.%20gRPC%20vs.%20REST%20in%20Practice/measure-size.js) |
| **L2** (Lab 02: Failure Model Logs) | [Lab 7 — Simulating Failure Models](../7.%20Simulating%20Failure%20Models/README.md) | Real Node.js processes + local TCP proxy harness (`7/7` tests, Nov 28, 2026); **live Docker + Toxiproxy pending** | [FAILURE_LOG.md](../7.%20Simulating%20Failure%20Models/FAILURE_LOG.md), [verification.md](../7.%20Simulating%20Failure%20Models/verification.md) |
| **L3** (Lab 03: Consistency Trade-off) | [Lab 6 — Consistency Trade-off Explorer](../6.%20Consistency%20Trade-off%20Explorer/README.md) | Local Python TCP RESP2 harness (`6/6` tests + 100-sample shape check, Nov 19, 2026); **live Docker Redis pending** | [verification.md](../6.%20Consistency%20Trade-off%20Explorer/verification.md), [plot.py](../6.%20Consistency%20Trade-off%20Explorer/plot.py) |

> **Provenance rule:** Numbers printed inside the course source image are labeled **Source reference**. Measurements executed in this workspace are labeled **Repo measured** (live WSL 2) or **Repo local harness** (simulated proxy/RESP2 on loopback). No live Docker numbers have been fabricated for Labs 6 or 7.

```mermaid
flowchart LR
    L1["L1 / Lab 5: RPC vs. REST Benchmarks"] --> DR["Distributed Systems Decision Record"]
    L2["L2 / Lab 7: Failure Model Logs & Retries"] --> DR
    L3["L3 / Lab 6: Consistency vs. Latency Trade-off"] --> DR

    DR --> K1["Knob 1: Protocol (gRPC vs. REST)"]
    DR --> K2["Knob 2: Retry Policy by Failure Cause"]
    DR --> K3["Knob 3: Consistency Level (Strong vs. Eventual)"]
```

Each prior lab pins down one independent design axis so future services can select protocol, retry behavior, and consistency explicitly from evidence rather than guesswork.

---

## 1. Protocol choice — RPC vs. REST

| Workload signal | Pick | Why (Source reference from Module Lab 01) | Repo Lab 5 measured evidence (WSL 2, Nov 15, 2026) |
| --- | --- | --- | --- |
| Service-to-service, high RPS, latency-sensitive | **gRPC** | 59.12% smaller wire payload (`112 B` vs. `274 B`), ~17% higher throughput (`3,458` vs. `2,955 req/s`), 8.5x tighter p99 (`55 ms` vs. `469 ms`) | **41.41% smaller** than actual REST `GET` bodies (`150 B` framed gRPC vs. `256 B` REST) / **45.26% smaller** than reference JSON (`274 B`); **2.22x** median throughput (`26,223.05` vs. `11,795.19 req/s`); **1.63x** tighter median p99 (`6.32 ms` vs. `10.29 ms`; REST p99 range `8.79–42.35 ms`) |
| Browser client, third-party users, easy to debug by hand | **REST** | JSON is human-readable; no extra tools or `.proto` compiler needed | Verified live `GET /users/u-42` returns plain UTF-8 JSON (`HTTP 200`, `256 B`) and `HTTP 404` `{"error":"not_found"}` |
| Services in many languages that need to evolve safely | **gRPC** | `.proto` enforces a typed schema; `proto3` skips zero-valued fields on the wire | Verified in [user.proto](../5.%20gRPC%20vs.%20REST%20in%20Practice/proto/user.proto): empty `{}` encodes to `0` raw Protobuf bytes and resolves to gRPC `NOT_FOUND` |
| Needs to work with many clients, cache at the HTTP layer | **REST** | `GET` responses can be cached by browsers/CDNs/proxies; works with any HTTP client | Standard HTTP/1.1 `GET /users/:id` works with `curl`, browsers, and `wrk` out of the box |

**Rule of thumb:** Default to **gRPC** inside the service mesh; expose **REST** at the public edge.

**Reconciling `112 B` (source) vs. `150 B` (Repo Lab 5):** Both numbers are accurate for their configurations. Lab 5 confirmed that loading `user.proto` with default `camelCase` naming via `fromObject` silently drops `snake_case` keys (`user_id`, `created_at`, `email_opt_in`, `page_size`), shrinking the encoded payloads to `0 B` request + `102 B` response + `10 B` gRPC framing = **`112 B`** (`59.12%` below `274 B`). Setting `keepCase: true` preserves every field, yielding `11 B` request + `139 B` response = **`150 B`** (`45.26%` below `274 B`, `41.41%` below actual `256 B` REST `GET` bodies). Throughput and p99 ratios also vary with CPU count and tool setup, so treat the **direction** (gRPC smaller, faster, tighter tail) as portable and re-benchmark on target hardware before sizing capacity.

---

## 2. Failure mode — retry policy

Each failure shows up as a different **wire signature** on the network. The retry policy must match the **cause**, not the surface symptom.

| Failure mode | Wire signature (lab proxy setup) | Best retry policy | Why | Repo Lab 7 local harness evidence (`retry-experiment.js`) |
| --- | --- | --- | --- | --- |
| **Crash** (process dead) | `err=ECONNRESET` on every call (`0/20 ok`) | **Don't retry (known dead)** / **Bounded retry `1.5 s x 3` (unknown state)** | A dead node will not come back mid-request; exponential backoff wastes `~10.6 s` (under `1.5 s / 3 s / 6 s` delays) | `node-1` killed: `no-retry` failed in `2.3 ms` avg vs. `exponential-backoff` wasting `1,528.0 ms` avg (`0/3` ok) even with scaled `[500, 1000] ms` pauses; bounded retry capped attempts |
| **Omission** (flaky link, ~50% drop) | `err=ECONNREFUSED` on ~50% of calls (`11/20 ok` source Docker; `9/20 ok` Lab 7 harness) | **Fast retry, no backoff** (for independent random drops) | The link and server are healthy; the next packet usually gets through immediately | Random 50% `reset_peer`: `fast-retry` lifted success from `37.5%` (`no-retry`) to `91.7%` in `1.3 ms` avg (`1.79` attempts); backoff slowed recovery to `552.4 ms` |
| **Temporal** (slow server) | `err=timeout` at `~1500 ms` on every call (`0/20 ok`) | **Retry with a longer timeout** (e.g., `5 s x 3` attempts) if SLA allows; otherwise fail fast | Backoff cannot speed up a consistently slow server; retrying with the same short timeout fails every time | `2000 ms` latency toxic: `longer-timeout` (`3500 ms` retries) scored `2/2 (100%)` in `3,523.5 ms` avg; every `1500 ms`-timeout retry policy scored `0/2` and wasted `4,526–6,043 ms` (vs. `1,510.5 ms` fail-fast on `no-retry`) |

**Rule of thumb:** Match the policy to the **cause**. Dead node -> cap and give up. Flaky link -> retry right away. Slow server -> raise the timeout, or fail fast.

```mermaid
flowchart TD
    E["Client call fails"] --> S{"Wire signature & pattern"}
    S -->|"100% fast resets/refusals + failed health check"| C["Crash (dead node)"]
    S -->|"Intermittent ~50% drops; peers & retries succeed"| O["Omission (flaky path)"]
    S -->|"100% silence until client timeout fires"| T["Temporal (slow server)"]

    C --> C1["Known dead: fail fast + circuit breaker; Unknown: bounded retry + timeout"]
    O --> O1{"Independent drops or burst blackout?"}
    O1 -->|"Independent random drops"| O2["Fast retry, no backoff (capped attempts)"]
    O1 -->|"Correlated blackout / congestion"| O3["Short backoff + jitter (capped attempts)"]
    T --> T1{"Does caller SLA allow a longer deadline?"}
    T1 -->|"Yes"| T2["Retry with longer timeout (capped attempts)"]
    T1 -->|"No"| T3["Fail fast & surface HTTP 503 / gRPC DEADLINE_EXCEEDED"]
```

Diagnose failures using **error rate, timing, and health-check state together**, then select the matching retry branch instead of defaulting blindly to exponential backoff.

### Important failure-model clarifications

1. **Source graphic vs. Table 2 discrepancy:** The stylized overview illustration at the top of the source image prints generic textbook labels (`Crash -> Retry with backoff`, `Omission -> Retry with timeout + backoff`, `Temporal -> Retry with higher timeout + jitter`). Those labels **contradict** Table 2, Table 4, and Lab 7's empirical measurements (which explicitly show backoff hurts on Crash and adds needless delay on random Omission). **Follow Table 2 and Table 4**, and reserve **backoff + jitter** (randomized delay) for correlated outages, rate limits, or congested backends where synchronized retries would trigger a retry storm.
2. **Toxiproxy artifact vs. direct TCP sockets:** In Lab 7, Crash produced `ECONNRESET` because Toxiproxy's listener stayed open and reset the client socket after dialing dead `node-1`, whereas Omission produced `ECONNREFUSED` because toggling `enabled: false` closed the proxy listener port. On a **direct** client-to-server connection with no proxy, a dead process normally returns `ECONNREFUSED` immediately, while mid-flight network drops surface as `ECONNRESET` or packet-drop timeouts. Never classify a failure solely from one OS error code.
3. **Random drops vs. burst blackouts:** Lab 7 tested both omission shapes. On independent 50% `reset_peer` drops, `fast-retry` achieved `91.7%` in `1.3 ms`. On a **600 ms continuous blackout**, `fast-retry` exhausted all 3 attempts inside the blackout (`0/3` ok, `1.3 ms`), while backoff recovered `3/3 (100%)` once the blackout ended (`1,522.7 ms`).

---

## 3. Consistency level — staleness behaviour

| Consistency level | Staleness behaviour | When to pick it | Examples |
| --- | --- | --- | --- |
| **Eventual** | Reads may return old data; no promise about how old while writes are in flight | When showing roughly-correct data is fine and low read latency matters most | View counts, likes, product reviews, recommendation feeds |
| **Strong / read-your-writes** | **Read-your-writes:** every read sees the latest write from the *same* user. **Linearizable strong:** every user sees one globally up-to-date answer | Read-your-writes: when a user must immediately see their own update. Linearizable strong: when **two users must see the same answer** (shared invariant) | Bank balances, inventory counts, seat reservations |

### The trade-off in one line

> **Strong consistency reduces staleness but costs more latency; eventual consistency is faster but may show stale data.**

Strong reads (or synchronized writes) must coordinate with replicas or wait for acknowledgments, adding network round trips to response latency. Eventual reads skip coordination and reply immediately from a local replica, but may return data that is several writes behind the primary.

```mermaid
flowchart LR
    W["Client Write (INCR counter)"] --> M["Primary / Master"]
    M -.->|"Background async replication"| R["Read Replica"]

    E["Eventual Read"] -->|"Skip wait -> immediate GET"| R
    R -->|"Low latency; staleness >= 0 writes"| EO["Fast, possibly stale"]

    S["Strong Read (WAIT 1 1000 / Quorum)"] -->|"1. Coordinate & wait for replica ack"| M
    M -.->|"2. Replica confirms copy"| R
    S -->|"3. GET after ack == 1"| R
    R -->|"Higher latency; staleness == 0"| SO["Fresh, higher latency"]
```

Coordination is the direct physical cause of the latency gap: removing the wait lowers latency but exposes the replication lag window.

### Lab 6 evidence and accuracy notes

| Metric (Repo Lab 6 local TCP RESP2 harness, `n = 100`, `replication_delay_s = 0.008`) | Eventual (`concurrent`) | Strong (`WAIT 1 1000`) |
| --- | ---: | ---: |
| Max staleness observed (writes behind primary) | `124` | `0` |
| Average `WAIT` time (ms) | — | `15.18` |
| Average read / total end-to-end latency (ms) | `0.22` | `15.42` |
| Replica acknowledgments (`acks`) | — | `1` on `100/100` samples |

- **Environment status:** Live Docker Compose Redis (`results_eventual.csv`, `results_strong.csv`, `chart.png`) has not yet been executed on this host because Docker Engine is unavailable; the local Python RESP2 harness verified script mechanics, trade-off direction, and timeout degradation (`250 ms` lag with `25 ms` `WAIT` timeout returned `acks = 0` and non-zero staleness). Note that Windows timer resolution rounded the `8 ms` simulated lag to `~15 ms`.
- **Chart geometry vs. schematic graphic:** The overview illustration at the top of the source image sketches `Strong Consistency` as a rising curve spanning across increasing staleness. In the real scatter plot produced by Lab 6 ([plot.py](../6.%20Consistency%20Trade-off%20Explorer/plot.py)), successful strong reads (`acks >= 1`) form a **vertical cluster pinned at `staleness = 0`** at higher latency, while eventual reads scatter horizontally across `staleness >= 0` at low latency. Strong consistency only shows staleness if `WAIT` **times out (`acks = 0`)**.
- **Read-your-writes vs. multi-user strong consistency:** Redis `WAIT 1 1000` guarantees **read-your-writes** for the single client that waited (assuming `acks >= 1` and no failover), and confirms *in-memory* copy rather than crash-proof disk consensus. When **two different users** must never oversell the last seat or double-spend a bank balance, use durable transactional storage (e.g., ACID primary with serializable/locking transactions) or consensus-backed quorum replication (Raft/Paxos) rather than Redis `WAIT` alone.

---

## 4. Combined decision cheat-sheet

| Situation | Protocol | Consistency | Retry policy |
| --- | --- | --- | --- |
| Internal RPC, critical write (e.g. payment) | **gRPC** | **Strong** (`WAIT` / quorum read) | **Bounded retry + timeout, idempotency key** |
| Internal RPC, read-heavy telemetry | **gRPC** | **Eventual** (read replica) | **Fast retry, no backoff** |
| Public API, cacheable read | **REST** (`HTTP GET`) | **Eventual** | **Bounded retry + timeout** |
| Public API, user-facing write | **REST** | **Strong** | **Bounded retry + timeout, idempotency key** |
| Flaky mobile network (omission) | **Either** (gRPC or REST) | **Either** (eventual is fine, user can't tell) | **Fast retry, no backoff** — the link is fine, the next packet usually gets through |
| Server known to be down (crash) | **Either** (any client) | **N/A** — reads/writes can't succeed anyway | **Fail fast**, circuit-breaker open, retry only after health check passes |
| Server consistently slow (temporal) | **Either** (any client) | **Either** (eventual ok for reads, strong if user blocks on write) | **Retry with longer timeout** if the SLA allows, otherwise surface `503` to the user |

### Production guardrails for the cheat-sheet

- **Idempotency keys are a server contract, not a header alone:** Sending an `Idempotency-Key` prevents duplicate charges on retry **only** if the server stores `(caller_scope, idempotency_key)` **atomically** in the same transaction as the state mutation (e.g., via a `UNIQUE` database constraint), returns the stored outcome on identical retries, rejects mismatched request bodies, and defines an expiry window (TTL).
- **Durable consensus for critical financial writes:** Row 1 lists `Strong (WAIT / quorum read)` to connect directly to Lab 6's vocabulary. In real payment systems, prefer durable ACID transactions or consensus quorum writes (Raft/Paxos/synchronous relational commits) over Redis `WAIT`, because `WAIT` only confirms in-memory replication and can still lose writes during an unclean failover.
- **Circuit breakers protect both sides during Crash:** A **circuit breaker** tracks recent failures in three states: **Closed** (normal traffic) -> **Open** (fail fast immediately after repeated failures so callers do not waste threads) -> **Half-Open** (allow a limited health-check probe after a cooldown; close only if it succeeds).
- **Flaky mobile nuance:** Fast retry without backoff on mobile is safe only for **idempotent** operations (or writes guarded by an idempotency key) with a small attempt cap (e.g., 2–3 tries). If packet loss comes from an elevator/tunnel blackout or cell congestion rather than isolated packet drops, switch to bounded backoff with jitter. Also note that mobile/web clients traversing public proxies usually speak REST/HTTP (or gRPC-Web) rather than raw HTTP/2 gRPC.

---

## 5. How to use this record later

When designing any new service in a later milestone, work through the four tables in order:

1. **Protocol (gRPC vs. REST)** — based on who the client is (internal service vs. browser/third-party) and how tight the latency SLO is.
2. **Failure mode (Crash / Omission / Temporal)** — based on what the wire shows when something goes wrong (pattern, timing, health state).
3. **Retry policy** — matched to the failure mode (cause), not the symptom, with idempotency keys on all retried writes.
4. **Consistency level** — based on whether a stale read would break a business invariant (e.g., overselling inventory or wrong balance).

### Independent knobs at design time, coupled budgets at runtime

Protocol, retry policy, and consistency level are **independent design choices** (you can combine REST + Strong or gRPC + Eventual), **but their runtime budgets interact**:

```mermaid
flowchart LR
    K1["Protocol Choice (HTTP/1.1 JSON vs. HTTP/2 Protobuf)"] -->|"Changes serialization and connection blast radius"| B["End-to-End Request Budget (Latency SLO + Correctness)"]
    K3["Consistency Level (Eventual vs. Quorum / WAIT)"] -->|"Adds replica coordination latency"| B
    B -->|"Constrains timeout and retry ceiling"| K2["Retry Policy and Circuit Breaker (Timeout, Attempts, Idempotency)"]
```

Specifically:
- Turning up **Consistency** (eventual -> strong quorum) adds coordination milliseconds, so your **Retry timeout** must stay higher than normal strong-read p99 or healthy requests will misclassify as Temporal timeouts.
- Turning on **Retries** for any state-changing endpoint requires an **idempotency key** so a Temporal timeout *after* the server committed cannot double-apply the write.
- Selecting **gRPC (HTTP/2)** multiplexes many RPCs on one TCP connection, so a single dead TCP socket resets every in-flight stream on that channel unless the client/mesh load-balances across multiple connections or healthy endpoints.

### Worked example: Designing a new Concert Ticket Service

Applying all four tables in order to two endpoints of a new **Concert Ticket Service**:

| Design step | Endpoint A: Public `GET /events/:id/stats` (live page views & interest count) | Endpoint B: Internal `PaymentService.ChargeAndReserveSeat` (final checkout) |
| --- | --- | --- |
| **1. Protocol** | **REST (`HTTP GET`)** — called by browsers/mobile apps; cacheable at CDN/HTTP edge | **gRPC** — internal service-to-service call on hot checkout path; strict `.proto` schema across languages |
| **2. Failure mode focus** | Public edge sees intermittent Omission drops and occasional slow analytics replicas (Temporal) | Downstream DB/payment node may Crash (`ECONNRESET`/failed health) or stall under load (Temporal `timeout`) |
| **3. Retry policy** | **Bounded retry + short timeout** (e.g., `500 ms x 2`); safe without idempotency key because `GET` is read-only | **Bounded retry + timeout** (e.g., `2000 ms x 2`) + **atomic `idempotency_key`**; open **circuit breaker** on sustained Crash; surface `503` if Temporal exceeds checkout SLA |
| **4. Consistency level** | **Eventual** (read replica / edge cache) — showing `4,210` instead of `4,218` views breaks no invariant | **Strong** (durable ACID primary / quorum commit) — two buyers must never reserve seat `A-12` at the same time |

---

## 6. Conclusion

Strong consistency removes staleness by adding latency; eventual consistency removes latency by allowing staleness. Failure modes have distinct wire signatures, and the right retry policy depends on the **cause**, not the surface symptom. Protocol choice (`gRPC` vs. `REST`) is driven primarily by who the client is and how tight the latency SLO is. These three decisions — **protocol, retry policy, and consistency level** — are independent design knobs, and this record is the reusable cheat-sheet for setting each one explicitly in future system designs.
