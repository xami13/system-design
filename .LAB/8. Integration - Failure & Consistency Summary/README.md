# Integration: Failure & Consistency Summary

Source: [8. Integration - Failure & Consistency Summary.png](../src/8.%20Integration%20-%20Failure%20%26%20Consistency%20Summary.png) | [Decision record](decision-record.md) | [Verification record](verification.md)

When you build a distributed system — software split across multiple machines talking over a network — you constantly face three practical questions: **how should two machines talk** (protocol), **what should happen when a call fails** (retry policy), and **how fresh must every read be** (consistency level)?

This integration lab combines our three hands-on module experiments into one reusable engineering cheat-sheet: [decision-record.md](decision-record.md). No new server code or container cluster is required here; this is a design-and-synthesis deliverable grounded directly in the evidence from Labs 5, 6, and 7.

---

## 1. Objective, module mapping, and acceptance criteria

**Objectives (from the lab image):**

1. Combine the **RPC vs. REST comparison** (Module Lab 01), **failure-model log** (Module Lab 02), and **consistency trade-off chart** (Module Lab 03) into a single **Distributed Systems Decision Record**.
2. Match each failure mode (**Crash**, **Omission**, **Temporal**) to the client retry policy that fixes it.
3. Match each consistency level (**Eventual**, **Strong / read-your-writes**) to a clear latency trade-off grounded in recorded measurements.

**Module-to-repository lab mapping:**

Because earlier repository labs covered requirements and TCP basics before this module began, the course's `L1 / L2 / L3` labels map to these repository folders:

| Course label | Repository lab | Key evidence files |
| --- | --- | --- |
| **L1 (Lab 01)** | [Lab 5 — gRPC vs. REST in Practice](../5.%20gRPC%20vs.%20REST%20in%20Practice/README.md) | [verification.md](../5.%20gRPC%20vs.%20REST%20in%20Practice/verification.md), [measure-size.js](../5.%20gRPC%20vs.%20REST%20in%20Practice/measure-size.js), [user.proto](../5.%20gRPC%20vs.%20REST%20in%20Practice/proto/user.proto) |
| **L2 (Lab 02)** | [Lab 7 — Simulating Failure Models](../7.%20Simulating%20Failure%20Models/README.md) | [FAILURE_LOG.md](../7.%20Simulating%20Failure%20Models/FAILURE_LOG.md), [retry-experiment.js](../7.%20Simulating%20Failure%20Models/retry-experiment.js), [verification.md](../7.%20Simulating%20Failure%20Models/verification.md) |
| **L3 (Lab 03)** | [Lab 6 — Consistency Trade-off Explorer](../6.%20Consistency%20Trade-off%20Explorer/README.md) | [verification.md](../6.%20Consistency%20Trade-off%20Explorer/verification.md), [measure_strong.py](../6.%20Consistency%20Trade-off%20Explorer/measure_strong.py), [plot.py](../6.%20Consistency%20Trade-off%20Explorer/plot.py) |

**Assumptions:**

- The source image defines all required sections, four tables, rules of thumb, and workflow order.
- Existing repository artifacts from Labs 5, 6, and 7 supply the local evidence; where the host lacked Docker Engine (Labs 6 and 7), local TCP harness measurements are clearly separated from course Docker references and pending live container runs.

**Acceptance criteria:**

| Criterion | How it is verified |
| --- | --- |
| All 4 decision tables (Protocol, Failure->Retry, Consistency->Staleness, 7-row Combined Cheat-Sheet) and 4-step usage order appear in [decision-record.md](decision-record.md) | Automated checks in [verify.ps1](verify.ps1) + manual source audit in [verification.md](verification.md) |
| Source reference numbers and repository Lab 5/6/7 measurements are reconciled transparently without inventing live Docker outputs | Cross-lab numerical audit in [verification.md](verification.md) + provenance checks in [verify.ps1](verify.ps1) |
| Source-image graphic contradictions (retry labels and strong-consistency curve shape) and key caveats (proxy vs. direct sockets, read-your-writes vs. linearizability, idempotency atomicity) are explicitly documented | Explicit clarification sections checked by [verify.ps1](verify.ps1) |
| All relative Markdown links (including source image and Labs 5–7 artifacts) resolve and all Markdown/Mermaid fences are structurally valid | Automated link, heading, and fence checks in [verify.ps1](verify.ps1) |

---

## 2. The 80/20 mental model: three independent knobs

If you remember only **20%** of this lab, remember this model — it explains **80%** of real distributed-system communication and data decisions:

Think of running a **busy restaurant chain with a central kitchen and neighborhood pickup counters**:

1. **Protocol (how orders travel — REST vs. gRPC):**
   - Customers at the front counter write orders in plain English on paper slips (**REST + JSON**): anyone can read, inspect, or photocopy them with zero special equipment.
   - Chefs inside the kitchen shout compact two-digit ticket codes over an intercom (**gRPC + Protobuf**): much shorter, faster, and strictly formatted, but only works between staff who share the code book (`.proto`).
2. **Retry policy (what to do when a call fails — Crash vs. Omission vs. Temporal):**
   - If a branch kitchen burned down (**Crash**), calling it five times with longer waits changes nothing — stop calling and route around it (**fail fast / circuit breaker**).
   - If the phone line crackled and dropped one syllable (**Omission**), immediately saying it again works right away (**fast retry, no backoff**).
   - If the oven takes 20 minutes while your timer rings at 15 (**Temporal**), restarting the order with another 15-minute timer guarantees failure every time — either **raise the timer** if the customer can wait, or tell them honestly you cannot make it in time (**HTTP `503`**).
3. **Consistency level (how fresh the menu board must be — Eventual vs. Strong):**
   - A "meals served today" counter on the wall can lag by a few seconds (**Eventual consistency**): instant to read, tiny staleness hurts nobody.
   - The "last 1 steak left" tally cannot lag (**Strong consistency**): two cashiers must coordinate before promising that steak, which takes extra time (**higher latency**) so nobody gets double-booked.

**Where this analogy breaks down:** In a restaurant, a manager can walk over and *see* whether the kitchen is dead or just busy. Over a network, your client only sees **wire symptoms** (an immediate socket reset, a refused port, or silence until a timeout expires), and a timed-out write might actually have **succeeded** right after you gave up — which is why retrying state-changing calls without a server-enforced **idempotency key** can charge a customer twice! Also, while you *pick* the three knobs independently on paper, at runtime turning Consistency up to Strong eats into your latency budget and forces you to calibrate your timeouts accordingly.

```mermaid
flowchart LR
    K1["Knob 1: Protocol (Who is the client?)"] --> S["Service Design"]
    K2["Knob 2: Retry Policy (What broke on the wire?)"] --> S
    K3["Knob 3: Consistency (Does stale data break an invariant?)"] --> S
```

Start every new service design by setting each knob intentionally rather than copying defaults from an unrelated endpoint.

---

## 3. Starting from zero

Every technical term and acronym used in this lab, defined plainly before you rely on it:

- **API (Application Programming Interface):** The agreed contract (paths, method names, inputs, outputs, and error codes) two programs use to talk.
- **REST (Representational State Transfer):** An API style built on standard **HTTP (Hypertext Transfer Protocol)** methods like `GET` and `POST`, resource URLs like `/users/u-42`, and human-readable **JSON (JavaScript Object Notation)** text bodies.
- **RPC (Remote Procedure Call) & gRPC:** Calling a named function on another computer (like `GetUser`) as if it were local. **gRPC** is Google's high-performance RPC framework carrying compact binary **Protobuf (Protocol Buffers)** payloads over **HTTP/2** (which multiplexes many requests simultaneously on one TCP connection).
- **Schema (`.proto`):** A strict machine-readable contract listing exact message fields, types, and field numbers so services written in different languages (Go, Python, Node.js, Java) stay compatible as APIs evolve. In `proto3`, fields left at their zero/default value (`0`, `""`, `false`) are omitted on the wire.
- **RPS (Requests Per Second) & Latency Percentiles (`p50`, `p99`):** RPS measures throughput (how many requests finish each second). **`p50` (median)** means half of requests finished faster; **`p99` (99th percentile tail latency)** means 99% finished faster while the slowest 1% took at least that long — tail latency is what causes cascading timeouts.
- **Service Mesh vs. Public Edge:** The **public edge** is the outward-facing layer reached by browsers, mobile apps, and external partners (where REST shines). The **service mesh** is the internal network connecting your own backend microservices (where gRPC shines).
- **SLO (Service Level Objective) & SLA (Service Level Agreement):** An **SLO** is your internal reliability/latency goal (e.g., `p99 < 200 ms`); an **SLA** is an external promise to customers that carries penalties if breached.
- **TCP (Transmission Control Protocol):** The reliable byte-stream transport layer beneath HTTP/1.1 and HTTP/2. Connections open with a handshake (`SYN`) and can be abruptly torn down with a reset (`RST`).
- **Wire signature:** The observable fingerprint a failure leaves on the client — its error code (`ECONNRESET`, `ECONNREFUSED`, `timeout`), elapsed time (milliseconds), and failure fraction (`0/20` vs. `~50%`).
- **Crash, Omission, and Temporal failures:**
  - **Crash:** The remote server process stopped completely.
  - **Omission:** The server is alive, but the network or an intermediary drops a subset of packets/connections.
  - **Temporal (delay):** The server is alive and replies, but takes longer than the client's deadline (**timeout**).
- **`ECONNRESET`, `ECONNREFUSED`, and `timeout`:** `ECONNRESET` means an already-open TCP socket was abruptly reset (`RST`); `ECONNREFUSED` means nothing is listening on the target port; `timeout` means no complete response arrived before the client's safety clock expired.
- **Backoff, Exponential Backoff, and Jitter:** **Backoff** pauses between retries. **Exponential backoff** doubles the pause each time (e.g., `1.5 s`, `3 s`, `6 s`). **Jitter** adds randomness to each pause so thousands of clients do not retry at the exact same millisecond (preventing a **retry storm**).
- **Circuit Breaker & Health Check:** A **circuit breaker** stops calling a known-broken dependency immediately (**Open** state) after repeated failures, then sends a small **health check** probe after a cooldown (**Half-Open**) before resuming normal traffic (**Closed**).
- **HTTP `503 Service Unavailable`:** A standard status code telling the caller honestly *"this service cannot fulfill your request right now; try again later"* rather than hanging indefinitely.
- **Replication, Primary (Master), and Read Replica:** Keeping copies of data on multiple servers. Writes go to the **primary**, which copies changes to **read replicas**.
- **Staleness (Divergence Window):** How many writes behind the primary a replica is (`master_value - replica_value`).
- **Eventual Consistency, Read-Your-Writes, and Linearizable Strong Consistency:**
  - **Eventual:** Replicas catch up in the background; reads are fast but may return older values.
  - **Read-your-writes:** After *you* finish a write (e.g., Redis `WAIT 1 1000` succeeding with `acks = 1`), *your* next read is guaranteed to see that write.
  - **Linearizable strong consistency:** *Every* user across the entire system sees one globally consistent, up-to-date order of writes (required when two different users compete for the same bank balance or last seat).
- **Quorum & Redis `WAIT`:** A **quorum** requires a majority of replicas (e.g., 2 of 3) to agree before declaring a read/write complete. Redis **`WAIT numreplicas timeout`** pauses the client until `numreplicas` replicas acknowledge copying the write (or `timeout` ms elapses, returning `acks = 0`).
- **Invariant:** A business rule that must *never* be violated — for example, *"seat A-12 can be sold to at most one buyer"* or *"account balance never goes below zero."*
- **Idempotency & Idempotency Key:** An operation is **idempotent** if running it multiple times produces the exact same final state as running it once (like `GET /users/u-42` or `SET status = "paid"`). For non-idempotent writes (like `POST /payments`), the client attaches a unique **idempotency key**; the server stores that key **atomically** with the database write so retries return the original result instead of double-charging.

---

## 4. Folder structure and file responsibilities

```text
8. Integration - Failure & Consistency Summary/
  README.md           This zero-to-expert guide, diagrams, walkthroughs, and commands
  decision-record.md  Standalone one-page-style Distributed Systems Decision Record (core deliverable)
  verify.ps1          Automated structural, coverage, provenance, and link verification script
  verification.md     Dated audit results, cross-lab number verification, and known limitations
```

---

## 5. How the three prior labs feed the decision record

Each table in [decision-record.md](decision-record.md) traces directly back to concrete files and observations in Labs 5, 6, and 7:

```mermaid
flowchart TD
    subgraph Lab5["Lab 5 (Module L1): gRPC vs. REST"]
        L5A["user.proto & measure-size.js"]
        L5B["verification.md (WSL 2 wrk/ghz runs)"]
    end

    subgraph Lab7["Lab 7 (Module L2): Failure Models"]
        L7A["FAILURE_LOG.md (Crash/Omission/Temporal)"]
        L7B["retry-experiment.js (5 retry policies)"]
    end

    subgraph Lab6["Lab 6 (Module L3): Consistency Trade-off"]
        L6A["measure_eventual.py & measure_strong.py"]
        L6B["plot.py & verification.md (RESP2 harness)"]
    end

    L5A --> T1["Table 1: Protocol Choice"]
    L5B --> T1
    L7A --> T2["Table 2: Failure Mode -> Retry Policy"]
    L7B --> T2
    L6A --> T3["Table 3: Consistency -> Staleness & Latency"]
    L6B --> T3

    T1 --> T4["Table 4: Combined 7-Situation Cheat-Sheet"]
    T2 --> T4
    T3 --> T4
```

### Circuit-breaker lifecycle (for Crash failures in Table 4)

Table 4 recommends opening a **circuit breaker** when a server is known to be down (Crash). Here is the state machine behind that line:

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: Failure threshold exceeded (sustained Crash)
    Open --> Open: Fail fast immediately (no wasted network wait)
    Open --> HalfOpen: Cooldown timer expires
    HalfOpen --> Closed: Health check / probe succeeds
    HalfOpen --> Open: Health check / probe fails
```

Keeping the breaker **Open** protects caller threads and sockets while giving a restarting backend room to recover before receiving full traffic again.

### End-to-end trace: applying the 4 tables to a payment write

When you use [decision-record.md](decision-record.md) on a real **internal payment write** (Row 1 of Table 4), trace how all three knobs work together on the wire:

```mermaid
sequenceDiagram
    participant C as Checkout Service (gRPC Client)
    participant CB as Circuit Breaker
    participant P as Payment Service (gRPC Server)
    participant DB as Primary + Quorum Replicas

    C->>CB: Charge(order_id, idempotency_key="pay-918")
    alt Circuit Open (known Crash)
        CB-->>C: Fail fast immediately (no RPC sent)
    else Circuit Closed
        CB->>P: HTTP/2 Protobuf RPC (timeout 2000ms)
        P->>DB: Atomic txn: check idempotency_key + commit + quorum ack
        alt Commit succeeds, response lost (Temporal timeout)
            P--xC: Reply delayed past 2000ms -> DEADLINE_EXCEEDED
            C->>P: Bounded retry #2 with SAME idempotency_key="pay-918"
            P->>DB: Key already committed -> return saved receipt (no double charge)
            P-->>C: gRPC OK + receipt
        else Normal quorum commit
            DB-->>P: Durable quorum ack (staleness = 0)
            P-->>C: gRPC OK + receipt
        end
    end
```

Notice how **Protocol** (`gRPC`), **Consistency** (durable strong commit), and **Retry Policy** (bounded retry + timeout + atomic idempotency key + circuit breaker) reinforce each other end-to-end without leaving a gap for duplicate charges or infinite hangs.

---

## 6. Key engineering reconciliations and traps caught

Consolidating the source image against our verified repository artifacts uncovered **five high-value traps** documented in [decision-record.md](decision-record.md):

1. **Hero illustration vs. Table 2 retry rules:** The overview graphic at the top of the source image lists generic labels (`Crash -> Retry with backoff`, `Omission -> Retry with timeout + backoff`), directly contradicting Table 2, Table 4, and Lab 7's empirical benchmarks (where exponential backoff wasted `1.5–10.6 s` on a dead node). **Always trust the empirical tables (Tables 2 & 4)** over stylized overview graphics.
2. **Why Module Lab 01 reported `112 B` while Repo Lab 5 measured `150 B`:** In Lab 5 (`verification.md`), loading `user.proto` with Protobuf.js's default `camelCase` mapping caused `fromObject` to silently drop `snake_case` fields (`user_id`, `created_at`, `email_opt_in`, `page_size`), producing `0 B + 102 B + 10 B framing = 112 B` (`59.12%` below `274 B`). Preserving all fields with `keepCase: true` produced `11 B + 139 B = 150 B` (`45.26%` below `274 B`, `41.41%` below actual `256 B` REST `GET` bodies). Both prove Protobuf is dramatically smaller — and highlight why schema loader flags must be tested with full-payload assertions!
3. **Toxiproxy error codes vs. direct TCP sockets:** In Lab 7, Crash produced `ECONNRESET` (proxy port stayed open and reset after dialing dead `node-1`) while Omission produced `ECONNREFUSED` (proxy toggled `enabled: false`). Without a proxy, a dead server usually returns `ECONNREFUSED` and flaky drops produce `ECONNRESET` or timeouts. Always diagnose by **failure rate + timing + health checks** rather than one OS error string: **100% fast failures** = Crash, **~50% fast failures with fast successes** = Omission (even if the error prints `ECONNRESET`), and **100% failures right at the client timeout** = Temporal.
4. **Strong consistency chart geometry & scope:** The source graphic draws Strong Consistency as a rising curve across high staleness, whereas Lab 6's real scatter plot pins successful `WAIT 1 1000` samples vertically at **`staleness = 0`** at higher latency (only drifting right if `WAIT` times out with `acks = 0`). Further, Redis `WAIT` guarantees **read-your-writes** for the waiting client (in memory), while protecting two different users from double-booking requires **durable linearizable storage** (ACID primary / Raft / Paxos quorum).
5. **Random omission drops vs. burst blackouts:** Lab 7 proved `fast-retry, no backoff` wins on independent 50% drops (`91.7%` in `1.3 ms`), but fails `0/3` inside a continuous `600 ms` blackout where short backoff + jitter (`100%`) is needed to land after the outage clears.

---

## 7. Review and verification commands

**Prerequisites:** PowerShell (built into Windows; or `pwsh` on macOS/Linux) and any Markdown reader. No external packages, credentials, containers, or network access are required for Lab 8.

From the repository root (`D:\.dev\.system_design_poridhi`):

```powershell
# 1. Inspect the standalone decision record
Get-Content -LiteralPath '.LAB\8. Integration - Failure & Consistency Summary\decision-record.md' -Encoding UTF8

# 2. Run automated structural, coverage, provenance, and link checks
powershell -NoProfile -ExecutionPolicy Bypass -File '.LAB\8. Integration - Failure & Consistency Summary\verify.ps1'

# 3. Verify that the checker catches missing sections / broken links (negative failure test)
powershell -NoProfile -ExecutionPolicy Bypass -File '.LAB\8. Integration - Failure & Consistency Summary\verify.ps1' -TestFailure
```

**Expected results:**

- Command 2 prints `PASS:` for every structural, source-coverage, provenance, Mermaid-fence, and relative-link assertion, ending with `All 169 structural verification checks passed.` and exit code `0`.
- Command 3 validates temporary mutated copies with a missing section (Case A) and a broken relative link (Case B), confirming `verify.ps1` catches both defects and exits `0` with `Negative self-test passed (expected failure detected cleanly).`

**To generate live Docker measurements for upstream Labs 6 and 7 (optional, on a host with Docker Engine):**

- Lab 6 (live Redis `results_eventual.csv`, `results_strong.csv`, `chart.png`): follow the Docker Compose commands in [Lab 6 verification.md](../6.%20Consistency%20Trade-off%20Explorer/verification.md).
- Lab 7 (live Shopify Toxiproxy container run): follow `node verify.js --live` in [Lab 7 verification.md](../7.%20Simulating%20Failure%20Models/verification.md).

---

## 8. Troubleshooting, operational notes, and limitations

### Operational failure modes to guard against

- **Retry storm (cascading overload):** Hundreds of clients retrying simultaneously with zero backoff or identical backoff timers can turn a brief slowdown into a full outage. Always bound retry attempts, add **jitter** whenever backoff is used, and trip a **circuit breaker** on sustained Crash/overload.
- **Silent duplicate writes:** Retrying after a Temporal `timeout` is hazardous because the server may have committed the write just after your timeout fired. Never enable automatic retries on mutating calls without server-side atomic **idempotency keys**.
- **Unchecked `WAIT` timeout:** Redis `WAIT 1 1000` does not throw an error when the timeout expires — it returns `0`. Application code must inspect `acks` and either retry, read from the primary, or return an error (`503`) if zero-staleness is mandatory.
- **Tight timeout + Strong consistency mismatch:** Raising consistency from Eventual to Strong increases normal p99 latency. Update client timeouts and SLO budgets at the same time so healthy quorum waits do not trigger false Temporal timeouts. *Illustrative example:* if a healthy write takes `60 ms` and adding strong quorum adds `+40 ms` (`100 ms` total), leaving an `80 ms` timeout with 3 retries causes every healthy request to fail as a timeout while piling 3× duplicate write attempts onto a working server.

### Limitations and cleanup

- **Documentation synthesis lab:** Structural checks in [verify.ps1](verify.ps1) verify completeness, provenance clarity, syntax balance, and relative links — they do not prove runtime SLA compliance for a future service.
- **Upstream live container evidence pending:** As documented in [Lab 6 verification.md](../6.%20Consistency%20Trade-off%20Explorer/verification.md) and [Lab 7 verification.md](../7.%20Simulating%20Failure%20Models/verification.md), Docker Engine was not installed on this workstation, so Lab 6 and Lab 7 numbers cited here come from verified local TCP harnesses (explicitly labeled) alongside the course image's reference numbers. Lab 5 numbers come from live local WSL 2 `wrk`/`ghz` benchmarks.
- **Mermaid rendering:** All Mermaid code blocks were checked for balanced fences, supported diagram types, and quoted labels; live visual rendering in a browser/previewer was not executed.
- **Cleanup:** No background processes, containers, packages, or temporary files are created inside the workspace. Running `verify.ps1 -TestFailure` creates a temporary directory under the OS temp folder and deletes it automatically in a `finally` block.

---

## 9. Takeaways and self-check transfer exercise

**Key takeaways:**

1. **Protocol follows the caller:** gRPC inside the service mesh (smaller wire payloads, schema enforcement, tighter tail latency); REST at the public edge (human-readable JSON, HTTP caching, universal client support).
2. **Retry follows the cause:** Dead node -> fail fast + circuit breaker (never long exponential backoff). Random flaky link -> fast retry with zero backoff (short backoff + jitter for burst blackouts). Consistently slow server -> raise timeout if SLA allows, or fail fast with `503`.
3. **Consistency trades latency for freshness:** Eventual skips replica coordination for speed; Strong coordinates (adding latency) to protect invariants — and multi-user invariants need durable ACID/quorum storage, not single-client `WAIT` alone.
4. **Always pair retries on writes with atomic idempotency keys.**

### Transfer exercise (practice applying the 4 tables)

Try filling in the 4-table checklist for a **Ride-Hailing Dispatch System** with these three operations before checking your reasoning against [decision-record.md](decision-record.md):

1. **Driver GPS ping ingestion** (mobile driver app sending location every 3 seconds to show cars moving on nearby riders' maps).
2. **Rider booking confirmation** (rider taps "Book Ride"; system assigns one specific driver so two riders cannot claim the same driver).
3. **Internal fare-estimate lookup** (Trip Service calling Pricing Service inside the cluster under a strict `50 ms` p99 SLO when the Pricing Service is currently returning `timeout` at `1500 ms` on every call).

For each operation, decide: **(1) Protocol**, **(2) Expected failure mode & wire signature**, **(3) Exact retry policy + whether an idempotency key or circuit breaker is required**, and **(4) Consistency level + what invariant breaks if you pick the wrong one**.

**Transferable reference reasoning (illustrative example, not a lab requirement):**

| Operation | Protocol | Consistency | Retry policy & key takeaway |
| --- | --- | --- | --- |
| **1. Driver GPS ping** | **REST** (mobile HTTP) | **Eventual** (a 3 s lag on a map pin breaks no invariant) | **Capped fast retry, no backoff** for independent flaky mobile drops (or let the next 3 s ping supersede it during a burst blackout) |
| **2. Rider booking confirmation** | **REST** (public user write) | **Strong** (durable ACID/quorum — two riders must never claim the same driver) | **Bounded retry + timeout + atomic idempotency key** so a timeout retry returns the original booking instead of double-booking |
| **3. Internal fare-estimate lookup** | **gRPC** (internal hot path) | **Eventual** (read-only estimate) | **Fail fast and surface `503`** — exponential backoff with the same `1500 ms` timeout fails `0%` on a Temporal slowdown, and raising the timeout breaches the strict `50 ms` SLO |
