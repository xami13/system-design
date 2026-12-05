# Verification record

[Lab guide](README.md) | [Decision record](decision-record.md) | [Verification script](verify.ps1)

## 1. Scope

Lab 8 (`Integration: Failure & Consistency Summary`) is a design-and-synthesis documentation lab. It produces a consolidated [Distributed Systems Decision Record](decision-record.md), a beginner-friendly [README.md](README.md), and automated structural verification in [verify.ps1](verify.ps1). No new servers, databases, or containers are required by [the source image](../src/8.%20Integration%20-%20Failure%20%26%20Consistency%20Summary.png).

## 2. Source coverage checklist

Every visible element of [8. Integration - Failure & Consistency Summary.png](../src/8.%20Integration%20-%20Failure%20%26%20Consistency%20Summary.png) was audited against [decision-record.md](decision-record.md) and [README.md](README.md):

| Source element | Where covered | Review outcome |
| --- | --- | --- |
| Overview graphic (`L1`, `L2`, `L3` -> Decision Record -> Retry Policy & Consistency Trade-off) | `decision-record.md` (Evidence map + synthesis Mermaid) & `README.md` §5 | Covered; explicitly documents both discrepancies between the stylized overview graphic and the empirical tables/Lab 6 plot |
| Module-to-repository lab mapping (`L1` -> Lab 5, `L2` -> Lab 7, `L3` -> Lab 6) | `decision-record.md` (Evidence provenance) & `README.md` §1 | Covered with direct relative links to upstream verification artifacts |
| Table 1: Protocol choice — RPC vs. REST (all 4 workload rows + rule of thumb) | `decision-record.md` §1 | Complete; reconciles source Lab 01 numbers (`112 B`, `59.12%`, `3,458` vs. `2,955 req/s`, `55 ms` vs. `469 ms`) against Repo Lab 5 WSL 2 measurements (`150 B`, `41.41%` / `45.26%`, `26,223.05` vs. `11,795.19 req/s`, `6.32 ms` vs. `10.29 ms`) including the `keepCase: true` explanation |
| Table 2: Failure mode — retry policy (Crash, Omission, Temporal + wire signatures + rule of thumb) | `decision-record.md` §2 | Complete; adds Repo Lab 7 `retry-experiment.js` evidence (`2.3 ms` vs. `1,528.0 ms`; `91.7%` random omission vs. `0/3` 600 ms burst; `3,523.5 ms` longer timeout) and Toxiproxy vs. direct-socket caveat |
| Table 3: Consistency level — staleness behaviour (Eventual + Strong / read-your-writes + 1-line trade-off + coordination explanation) | `decision-record.md` §3 | Complete; reconciles Repo Lab 6 RESP2 harness evidence (`0.22 ms` / `max staleness = 124` vs. `15.42 ms` / `staleness = 0`) and distinguishes single-client read-your-writes (`WAIT`) from multi-user linearizable strong consistency |
| Table 4: Combined decision cheat-sheet (all 7 situations) | `decision-record.md` §4 | Complete; adds operational guardrails for atomic idempotency keys, durable quorum writes, circuit-breaker states, and mobile omission retries |
| How to use this record later (4-step order) + Conclusion | `decision-record.md` §5–§6 & `README.md` §5 | Complete; adds runtime budget coupling explanation and a concrete Concert Ticket Service worked example |

## 3. Cross-lab numerical provenance audit

Every figure cited in [decision-record.md](decision-record.md) was checked line-by-line against its upstream repository source:

| Claimed metric | Value in `decision-record.md` | Upstream source verified | Provenance class |
| --- | --- | --- | --- |
| Lab 5 gRPC vs. REST payload (`keepCase: true`) | `150 B` framed gRPC vs. `256 B` REST `GET` (`41.41%` smaller) / `274 B` reference JSON (`45.26%` smaller) | [Lab 5 verification.md](../5.%20gRPC%20vs.%20REST%20in%20Practice/verification.md) | Repo live measurement (WSL 2, Nov 15, 2026) |
| Lab 5 default `camelCase` reproduction | `0 B` req + `102 B` resp + `10 B` framing = `112 B` (`59.12%` below `274 B`) | [Lab 5 verification.md](../5.%20gRPC%20vs.%20REST%20in%20Practice/verification.md) & Lab 8 source image | Repo reproduction explaining source reference |
| Lab 5 median throughput & p99 | gRPC `26,223.05 req/s`, p99 `6.32 ms` vs. REST `11,795.19 req/s`, p99 `10.29 ms` (range `8.79–42.35 ms`) | [Lab 5 verification.md](../5.%20gRPC%20vs.%20REST%20in%20Practice/verification.md) | Repo live measurement (WSL 2, Nov 15, 2026) |
| Lab 6 Eventual vs. Strong (`WAIT 1 1000`) | Eventual `0.22 ms` avg, `max staleness = 124`; Strong `15.42 ms` avg (`15.18 ms` wait), `staleness = 0`, `acks = 1` (`100/100`) | [Lab 6 verification.md](../6.%20Consistency%20Trade-off%20Explorer/verification.md) | Repo local Python TCP RESP2 harness (`n = 100`, Nov 19, 2026); **live Docker pending** |
| Lab 7 Failure wire signatures & retries | Crash `0/20` `ECONNRESET`, `no-retry` `2.3 ms` vs. `backoff` `1,528.0 ms`; Random omission `fast-retry` `91.7%` (`1.3 ms`) vs. `no-retry` `37.5%`; Burst `600 ms` `fast-retry` `0/3` vs. `backoff` `3/3 (100%)`; Temporal `longer-timeout` `2/2 (100%)` (`3,523.5 ms`) | [Lab 7 FAILURE_LOG.md](../7.%20Simulating%20Failure%20Models/FAILURE_LOG.md) & [verification.md](../7.%20Simulating%20Failure%20Models/verification.md) | Repo local Node.js + TCP proxy harness (Nov 28, 2026); **live Docker pending** |

## 4. Automated verification executed

Verified on **December 2, 2026**, from repository root `D:\.dev\.system_design_poridhi`:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File '.LAB\8. Integration - Failure & Consistency Summary\verify.ps1'
powershell -NoProfile -ExecutionPolicy Bypass -File '.LAB\8. Integration - Failure & Consistency Summary\verify.ps1' -TestFailure
```

| Command | Exit code | Observed result |
| --- | ---: | --- |
| `verify.ps1` (normal mode) | `0` | **169/169 checks passed** (`All 169 structural verification checks passed.`): all 4 required files, all 4 decision tables + 7 combined scenarios + 4-step workflow + conclusion, Lab 5/6/7 provenance disclosures, single H1 per Markdown file, balanced code fences, all 8 Mermaid blocks (`4` in `decision-record.md`, `4` in `README.md`) with supported headers and zero HTML tags, and every relative Markdown link across all 3 docs |
| `verify.ps1 -TestFailure` (negative failure test) | `0` | **2/2 negative checks passed** (`Negative self-test passed (expected failure detected cleanly).`): Case A caught missing `## 4. Combined decision cheat-sheet`; Case B caught injected broken link `does-not-exist.md`, and temporary files were cleaned up automatically |

## 5. Limitations and open upstream checks

- **Structural vs. runtime proof:** `verify.ps1` checks document completeness, numerical provenance labels, Markdown heading/fence balance, Mermaid diagram headers, and local link resolution. It does not execute a network service or verify runtime SLAs for future architectures.
- **Upstream live Docker runs pending:** Docker Engine is not installed on this workstation, so live Docker Compose benchmarks for [Lab 6](../6.%20Consistency%20Trade-off%20Explorer/verification.md) (`results_eventual.csv`, `results_strong.csv`, `chart.png`) and [Lab 7](../7.%20Simulating%20Failure%20Models/verification.md) (`ghcr.io/shopify/toxiproxy:2.9.0`) remain pending on a Docker-enabled host.
- **Mermaid visual rendering:** All Mermaid fenced blocks (`4` in `decision-record.md` and `4` in `README.md`) were inspected for balanced fences, supported diagram types, and quoted labels; live visual rendering in a browser/previewer was not executed.
