# Verification results

[Lab guide and setup](README.md) | [Failure log](FAILURE_LOG.md)

Verified on **November 28, 2026**, on Windows using **Node.js v24.19.0** (zero external npm packages required).

## Environment blocker (live Docker Compose + Shopify Toxiproxy not executed)

Live Docker Compose execution (`docker compose up --build` with `ghcr.io/shopify/toxiproxy:2.9.0` and `node:20-alpine`) could not be run on this host because:

- `docker` / `docker compose` is not installed (`Get-Command docker` returned nothing).
- `toxiproxy-server` is not installed locally.
- `wsl` returned `Wsl/E_ACCESSDENIED` in this environment.

All lab files, `docker-compose.yml` structure, `toxiproxy.json` configuration, real `server.js` and `client.js` execution, failure-injection flows, recovery resets, error handling, and all five retry policies were verified locally using the real Node.js process + TCP proxy harness in [verify.js](verify.js) and [retry-experiment.js](retry-experiment.js).

## Automated verification (`node verify.js --json`)

Command executed from the repository root (`d:\.dev\.system_design_poridhi`):

```powershell
node ".LAB\7. Simulating Failure Models\verify.js" --json
```

Exit code: `0`. All **7/7** automated tests passed:

| Test | Scope | Observed result |
| --- | --- | --- |
| `test_01_files_config_and_syntax` | Required files present (`docker-compose.yml`, `toxiproxy.json`, `package.json`, `server.js`, `client.js`, `retry-experiment.js`, `verify.js`); `toxiproxy.json` maps `node-1..3` (`0.0.0.0:30001..30003` -> `node-1..3:3000`, `enabled: true`); `docker-compose.yml` defines all 5 services, `node:20-alpine`, `ghcr.io/shopify/toxiproxy:2.9.0`, `8474:8474`, `/ping` healthchecks, and bridge network `labnet`; `node --check` passes on all 4 JS files | **PASS** |
| `test_02_baseline_healthy_cluster` | Spawned 3 real `server.js` processes + `LocalToxiproxy` on ephemeral loopback ports; ran real `client.js` (`ROUNDS=20`, `TIMEOUT_MS=1500`, `ROUND_DELAY_MS=250`) | **PASS**: `node-1` `20/20 ok (100.0%)` avg `4.8 ms` max `18 ms`; `node-2` `20/20 ok (100.0%)` avg `4.6 ms` max `18 ms`; `node-3` `20/20 ok (100.0%)` avg `4.6 ms` max `17 ms` |
| `test_03_failure_1_crash_and_recovery` | Killed real `node-1` child process (`SIGKILL`) while proxy remained up; ran `client.js` (`20` rounds); restarted `node-1` and checked recovery | **PASS**: `node-1` `0/20 ok (0.0%)`, `err=ECONNRESET`, `fail_avg_rtt=3.0 ms`, `fail_max_rtt=6 ms`; `node-2` & `node-3` `20/20`; `node-1` recovered `4/4 ok` after restart |
| `test_04_failure_2_omission_and_recovery` | Background loop toggled `POST /proxies/node-2` `enabled: false/true` every `600 ms` (5 cycles) while `client.js` ran 20 rounds; re-enabled listener and checked recovery | **PASS**: `node-2` `9/20 ok (45.0%)`, `err=ECONNREFUSED`, `fail_avg_rtt=1.5 ms`, `ok_avg_rtt=4.1 ms`; `node-1` & `node-3` `20/20`; `node-2` recovered `4/4 ok` |
| `test_05_failure_3_temporal_and_recovery` | Added `latency: 2000` toxic (`slow-down`) via `POST /proxies/node-3/toxics`; verified duplicate POST returned HTTP `409`; ran `client.js` (20 rounds, `TIMEOUT_MS=1500`); deleted toxic and checked recovery | **PASS**: `node-3` `0/20 ok (0.0%)` (confirming `settled` fix prevents `0/40` double-counting), `err=timeout`, `fail_avg_rtt=1509.5 ms`, `fail_max_rtt=1516 ms`; `node-1` & `node-2` `20/20`; `node-3` recovered `4/4 ok` after `DELETE` |
| `test_06_unreachable_proxy_fails_cleanly` | Failure scenario: pointed `client.js` at 3 unbound loopback ports (`ROUNDS=2`, `TIMEOUT_MS=500`) | **PASS**: exited with code `0`, printed `=== summary ===`, recorded `0/2 ok (0.0%)` with `err=ECONNREFUSED` on all 3 nodes without throwing |
| `test_07_retry_policy_matrix_experiment` | Executed `node retry-experiment.js --json` testing all 5 retry policies across Crash, random 50% `reset_peer` Omission, 600 ms burst Omission, and 2000 ms Temporal delay | **PASS**: Crash `no-retry` `2.3 ms` vs `exponential-backoff` `1528.0 ms`; Random omission `no-retry` `37.5%` vs `fast-retry` `91.7%` (`1.3 ms` avg); Burst 600 ms omission `fast-retry` `0%` vs `exponential-backoff` `100%`; Temporal `longer-timeout` `100%` (`3523.5 ms` avg) while all `1500 ms`-timeout policies scored `0%` |

> **Labeling note:** Local harness latencies (`1–6 ms` for Crash/Omission) are faster than container-to-container Docker bridge latencies (`~50 ms` for Crash in the source screenshot) because `LocalToxiproxy` runs over host loopback without container DNS resolution overhead. Wire signatures (`ECONNRESET`, `ECONNREFUSED`, `timeout` at `~1500 ms`), client summary behavior, Admin API semantics, and retry-policy trade-offs are directly exercised on real TCP sockets.

## Documentation checks

- Checked every relative Markdown link in [README.md](README.md), [FAILURE_LOG.md](FAILURE_LOG.md), and [verification.md](verification.md) against the filesystem (verified by scripted link check after writing all docs).
- Checked every fenced `mermaid` block in [README.md](README.md) for balanced fences, supported diagram types (`flowchart`, `sequenceDiagram`), and quoted labels containing punctuation. Mermaid diagram rendering in a browser/previewer was **not** executed.

## How to complete live Docker Compose verification

On a host with Docker Engine installed, run from `.LAB/7. Simulating Failure Models`:

```bash
docker compose up -d --build
docker compose ps
curl -s http://127.0.0.1:8474/proxies
node verify.js --live
docker compose down
```

`node verify.js --live` confirms the real Shopify Toxiproxy Admin API on `http://127.0.0.1:8474`, runs Baseline, Crash (`docker compose kill node-1`), Omission (`POST /proxies/node-2` listener toggles), and Temporal (`POST /proxies/node-3/toxics` with `latency: 2000`), asserts all client summaries, and restores every container and proxy to clean baseline state in its `finally` block.
