# Verification and benchmark results

[Lab setup and commands](README.md)

Measured on November 15, 2026, on one machine using Ubuntu 26.04 under WSL 2 (x86-64, 16 logical CPUs visible), Node.js 22.16.0, npm 10.9.2, `wrk` 4.1.0-4build3, and `ghz` 0.121.0. The lockfile pins Express 4.22.3, gRPC JS 1.14.7, proto-loader 0.8.1, and Protobuf.js 7.6.6.

`npm ci` installed 101 packages from the populated local cache in a clean directory without modifying the lockfile. Both lab listeners were stopped after the runs.

## Endpoint checks

`npm test` passed both test cases against the live servers.

| Check | Observed result |
| --- | --- |
| Existing ID `u-42` | HTTP `200` and gRPC `OK`, with equal decoded records including the nested preferences and all four tags |
| Unknown IDs `missing` and `constructor` | HTTP `404` with `{"error":"not_found"}` and gRPC `NOT_FOUND` |
| Empty gRPC message `{}` | Zero encoded Protobuf bytes and a live `NOT_FOUND` response |
| Successful request and response serialization | Measured JSON response length equals the live REST body length. Protobuf sizes match the serializers used by the gRPC method. |

## Message size

`npm run size` produced these byte counts for one successful lookup. The gRPC totals include a five-byte prefix per message. This measurement excludes the REST URL, HTTP headers and trailers, HTTP/2 frames, and transport overhead.

| Representation | Request bytes | Response bytes | Total bytes |
| --- | ---: | ---: | ---: |
| Actual REST `GET` bodies | 0 | 256 | 256 |
| Reference JSON bodies | 18 | 256 | 274 |
| Raw Protobuf messages | 6 | 134 | 140 |
| gRPC messages with framing | 11 | 139 | 150 |

The gRPC messages were **41.41% smaller** than the actual REST `GET` bodies under these counting rules, or **45.26% smaller** when compared with the reference JSON request and response. An additional check using the image's default schema loading and `fromObject` reproduced its 0-byte request and 102-byte response. Default field naming drops `user_id` from the request and `user_id`, `created_at`, `email_opt_in`, and `page_size` from the response when the input still uses `snake_case` keys.

## Load-test results

The load tools hit `127.0.0.1` sequentially with the same ID and a 10-second target per run. The order was REST then gRPC, gRPC then REST, and REST then gRPC. `wrk` used 64 connections across four threads. `ghz` used 64 concurrent workers on its default single connection and waited for in-flight calls to finish.

| API and run | Duration (s) | Completed requests | Requests/s | p50 (ms) | p99 (ms) | Reported errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| REST 1 | 10.01 | 121,057 | 12,095.14 | 4.89 | 42.35 | 0 |
| REST 2 | 10.00 | 115,177 | 11,514.32 | 5.21 | 10.29 | 0 |
| REST 3 | 10.01 | 118,034 | 11,795.19 | 5.12 | 8.79 | 0 |
| gRPC 1 | 10.00 | 262,214 | 26,223.05 | 1.91 | 6.32 | 0 |
| gRPC 2 | 10.00 | 263,895 | 26,392.82 | 1.93 | 5.83 | 0 |
| gRPC 3 | 10.00 | 221,860 | 22,187.34 | 2.30 | 6.97 | 0 |

`wrk` reported no socket or HTTP status errors, and `ghz` reported `OK` for every recorded call. The durations are rounded as printed by the tools. These medians are the middle values across the three reported runs for each metric.

| Metric | REST | gRPC |
| --- | ---: | ---: |
| Requests/s, median run value | 11,795.19 | 26,223.05 |
| p50, median run value (ms) | 5.12 | 1.93 |
| p99, median run value (ms) | 10.29 | 6.32 |

## Recommendation

Use gRPC for this service-to-service lookup when the callers can share the Protobuf contract and use an HTTP/2 gRPC client. Here it carried fewer message bytes, reached 2.22 times the median throughput, and recorded a lower p99 in each run. Use the REST endpoint when a browser, a third-party HTTP client, or a human operator needs direct access to JSON.

REST p99 ranged from 8.79 to 42.35 ms across the three runs. Evaluate tail latency under a deployment's real network, concurrency, and data-access conditions before using these numbers for a capacity or latency target. The results compare the full local stacks, including the clients, server libraries, encodings, and connection patterns.
