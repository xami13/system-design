# Failure Log and Retry Policy Results

[Lab guide and setup](README.md) | [Verification details](verification.md)

This log records the observed client behavior under **baseline**, **crash**, **omission**, and **temporal (delay)** failures, followed by the **retry policy** matrix showing which policy helps and which makes each failure worse.

> **Environment and provenance note:** Live Docker Compose with `ghcr.io/shopify/toxiproxy:2.9.0` could not be executed on this host because Docker Engine is not installed. The **Observed (local harness)** measurements below were recorded on **November 28, 2026** on Windows using **Node.js v24.19.0** running the real [server.js](server.js) processes (3 nodes), the real [client.js](client.js) probe (`ROUNDS=20`, `TIMEOUT_MS=1500`, `ROUND_DELAY_MS=250`), the local Toxiproxy-API-compatible TCP proxy in [verify.js](verify.js), and [retry-experiment.js](retry-experiment.js). The **Source Docker reference** column preserves the Docker Compose + Toxiproxy observations shown in Sections 9–10 of [the lab source image](../src/7.%20Simulating%20Failure%20Models.png) for direct comparison.

## 1. Baseline (no failures injected)

All three nodes (`node-1`, `node-2`, `node-3`) are alive and proxied with no active toxics.

| Node | Observed ok/total (local harness) | Observed avg / max RTT | Source Docker reference |
| --- | --- | --- | --- |
| `node-1` | `20/20 ok (100.0%)` | `4.8 ms` / `18 ms` | `20/20 ok (100.0%)`, avg `7.0 ms`, max `17 ms` |
| `node-2` | `20/20 ok (100.0%)` | `4.6 ms` / `18 ms` | `20/20 ok (100.0%)`, avg `7.4 ms`, max `19 ms` |
| `node-3` | `20/20 ok (100.0%)` | `4.6 ms` / `17 ms` | `20/20 ok (100.0%)`, avg `7.2 ms`, max `16 ms` |

## 2. Failure log table (Crash, Omission, Temporal)

| Failure | Node affected | Injection mechanism | Expected symptom (source spec) | Observed symptom (local harness) | Observed ok/total (local harness) | Healthy peer nodes | Source Docker reference (Section 9) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Crash** | `node-1` | Kill `node-1` process (`SIGKILL`; `docker compose kill node-1` in Docker) while proxy stays up | `err=ECONNRESET` from proxy forwarding to dead upstream; ~40–150 ms in Docker; `0/20` | `err=ECONNRESET`, `rtt = 1–6 ms` (`avg 3.0 ms`, `max 6 ms`) | `0/20 (0.0%)` | `node-2`: `20/20`, `node-3`: `20/20` | `err=ECONNRESET`, `rtt ≈ 46–147 ms (avg 51.5 ms)`, `0/20` |
| **Omission** | `node-2` | Toggle `node-2` proxy listener `enabled: false` / `true` every `600 ms` via `POST /proxies/node-2` | `FAIL err=ECONNREFUSED` on ~50% of rounds; ~2–12 ms; `~10/20` | `err=ECONNREFUSED` on failed calls, `fail rtt = 1–3 ms` (`avg 1.5 ms`); `ok rtt = 2–11 ms` (`avg 4.1 ms`) | `9/20 (45.0%)` | `node-1`: `20/20`, `node-3`: `20/20` | `err=ECONNREFUSED`, `rtt ≈ 7–11 ms (avg 7.1 ms)`, `11/20 (55.0%)` |
| **Temporal** | `node-3` | Add `2000 ms` `latency` toxic (`slow-down`) via `POST /proxies/node-3/toxics` | `FAIL err=timeout` at `~1500 ms` on every call; `0/20` | `err=timeout`, `rtt = 1502–1516 ms` (`avg 1509.5 ms`, `max 1516 ms`) | `0/20 (0.0%)` | `node-1`: `20/20`, `node-2`: `20/20` | `err=timeout`, `rtt ≈ 1502–1518 ms (avg 1507 ms)`, `0/20` *(note: Section 8.1 screenshot showed `0/40` due to unguarded timeout+error double-counting fixed in our `client.js`)* |

### Per-failure wire observations

1. **Crash failure (`node-1` killed):**
   - `node-1`'s proxy listener (`30001`) stays open and accepts the client's TCP connection.
   - When the proxy dials `node-1:3000`, the dead upstream refuses the connection (`TCP RST` / connect failure), so the proxy immediately resets the accepted client socket.
   - The client sees **`err=ECONNRESET`** in single-digit milliseconds locally (`3.0 ms` avg; `~50 ms` across container bridge DNS/networking in Docker). Restarting `node-1` immediately restored `4/4 ok (100.0%)`.
2. **Omission failure (`node-2` listener toggled off/on every `600 ms`):**
   - While `enabled: false`, the proxy closes its listening socket on port `30002`, so new client `SYN` packets hit a closed port and immediately return **`err=ECONNREFUSED`** (`1.5 ms` avg).
   - While `enabled: true`, requests succeed normally (`4.1 ms` avg). Across 20 rounds (`250 ms` spacing), `9/20 (45.0%)` succeeded and `11/20` failed — matching the expected ~50% flaky pattern. Keeping the listener enabled restored `4/4 ok (100.0%)`.
3. **Temporal failure (`2000 ms` latency toxic on `node-3`):**
   - `node-3` is alive and accepts connections, but the proxy delays delivery by `2000 ms`, which always exceeds `client.js`'s `TIMEOUT_MS=1500`.
   - Every call fails right at the client deadline with **`err=timeout`** (`1502–1516 ms`, avg `1509.5 ms`). Because `client.js` guards against double-counting with a `settled` flag, the summary accurately prints `0/20 ok (0.0%)` rather than `0/40`. Deleting the `slow-down` toxic (`DELETE /proxies/node-3/toxics/slow-down`) restored `4/4 ok (100.0%)`.

## 3. Retry policy reference table (source principles + measured results)

### Policy parameters tested in `retry-experiment.js`

- **No retry:** 1 attempt, `1500 ms` timeout, no backoff.
- **Bounded retry + timeout:** up to 3 attempts, `1500 ms` timeout each, fixed `200 ms` pause between retries.
- **Fast retry, no backoff:** up to 3 attempts, `1500 ms` timeout each, `0 ms` pause between retries.
- **Retry with exponential backoff:** up to 3 attempts, `1500 ms` timeout each, `[500 ms, 1000 ms]` backoff pauses (scaled down from multi-second production delays such as `[1500, 3000, 6000]` ms so the local run finishes quickly while demonstrating the same wasted wait).
- **Retry with longer timeout:** attempt 1 at `1500 ms`, then retries 2–3 at `3500 ms` (`0 ms` backoff), giving a `2000 ms` slow server room to reply if the SLA permits.

### Measured local harness results (`node retry-experiment.js`)

| Policy | Crash (`node-1` dead, 3 calls) | Omission — random 50% `reset_peer` (`node-2`, 24 calls) | Omission — 600 ms burst blackout (`node-2`, 3 calls) | Temporal — `2000 ms` delay (`node-3`, 2 calls) |
| --- | --- | --- | --- | --- |
| **No retry** | **Fastest fail:** `0/3 (0.0%)`, `1.0` attempt, `2.3 ms` avg (`ECONNRESET`) | `9/24 (37.5%)`, `1.0` attempt, `1.0 ms` avg — leaves ~50% user errors | `0/3 (0.0%)`, `1.0` attempt, `1.0 ms` avg (`ECONNREFUSED`) | **Fast explicit fail:** `0/2 (0.0%)`, `1.0` attempt, `1510.5 ms` avg (`timeout`) |
| **Bounded retry + timeout** | `0/3 (0.0%)`, `3.0` attempts, `416.0 ms` avg — **principled default** when node state is unknown (caps total wait) | `20/24 (83.3%)`, `1.79` attempts, `165.6 ms` avg — recovers, adds unnecessary pause | *(not run for burst)* | `0/2 (0.0%)`, `3.0` attempts, `4949.5 ms` avg — wastes ~5 s hitting same `1.5 s` wall |
| **Fast retry, no backoff** | `0/3 (0.0%)`, `3.0` attempts, `2.3 ms` avg — same fast wall time, wastes 2 extra connects | **Best for random drops:** `22/24 (91.7%)`, `1.79` attempts, `1.3 ms` avg | **Fails inside burst:** `0/3 (0.0%)`, `3.0` attempts, `1.3 ms` avg (all 3 attempts finish inside the 600 ms outage) | `0/2 (0.0%)`, `3.0` attempts, `4526.0 ms` avg — 3× `1.5 s` timeouts, still too short |
| **Retry with exponential backoff** | **Worse on dead node:** `0/3 (0.0%)`, `3.0` attempts, `1528.0 ms` avg (wastes `1.5 s` here; `~10.6 s` with 1.5 s/3 s/6 s backoff) | `20/24 (83.3%)`, `1.83` attempts, `552.4 ms` avg — works but slower than needed | **Recovers after window:** `3/3 (100.0%)`, `3.0` attempts, `1522.7 ms` avg (attempt 3 lands after 600 ms blackout ends) | **Worst waste:** `0/2 (0.0%)`, `3.0` attempts, `6043.0 ms` avg — backoff cannot speed up a consistently slow node |
| **Retry with longer timeout** | `0/3 (0.0%)`, `3.0` attempts, `2.3 ms` avg — longer timeout adds no value when RST arrives in ~1 ms | `22/24 (91.7%)`, `1.67` attempts, `1.3 ms` avg — succeeds only because it retries immediately; longer timeout is unnecessary | *(not run for burst)* | **Best if SLA allows:** `2/2 (100.0%)`, `2.0` attempts, `3523.5 ms` avg (`1.5 s` timeout + `2.0 s` slow reply) |

### Decision summary (matching Section 10 rule of thumb)

| Failure type | Wire signature | Policy that helps | Policy that makes it worse |
| --- | --- | --- | --- |
| **Crash** (dead node) | Fast `ECONNRESET` (`0/20`) | **No retry** when node is known dead; **bounded retry + timeout** as a safe default when state is unknown | **Exponential backoff** wastes seconds of caller latency (and threads/sockets) waiting on a process that will not return |
| **Omission** (flaky / random drops) | Fast `ECONNREFUSED` or `ECONNRESET` on ~50% of calls | **Fast retry, no backoff** for independent transient drops (recovers in ~1–50 ms); backoff only if drops occur in correlated multi-hundred-ms bursts or congestion | **No retry** exposes ~50% avoidable errors to users; **long backoff** adds needless latency on microsecond blips |
| **Temporal** (consistently slow node) | `timeout` right at `TIMEOUT_MS` (`~1500 ms`) on every call | **Retry with longer timeout** if the SLA allows (`~3.5 s` here); otherwise **fail fast (no retry)** at `1.5 s` | **Retrying with the same short timeout** (fast retry, bounded retry, or exponential backoff) multiplies wasted latency by 3×–4× and adds extra load to an already slow server |

**Rule of thumb:** Match the retry policy to the **cause**, not the surface symptom. A dead node is not coming back (cap attempts and give up). A randomly flaky link heals immediately (retry fast, with a small attempt cap and idempotency checks). A consistently slow server stays slow (raise the timeout if your SLA allows, or fail fast).
