# System Design

Beginner-friendly system design notes and hands-on labs covering requirements, networking, APIs, distributed communication, and consistency trade-offs.

## Theory

| # | Lesson | Topics |
| - | --- | --- |
| 1 | [1. Delivery Framework and Requirement Teardown](.Theory/1.%20Delivery%20Framework%2C%20Requirement%20Teardown.md) | Functional and non-functional requirements, scope boundaries, assumptions, and observable acceptance checks. |
| 2 | [2. Networking in System Design](.Theory/2.%20Networking%20in%20System%20Design.md) | Client–server requests, latency, partial failure, the OSI model, and encapsulation. |
| 3 | [3. Behind the Network](.Theory/3.%20Behind%20the%20network.md) | Switches, IPv4 subnets, ARP, routing, and network address translation (NAT). |
| 4 | [4. API Design](.Theory/4.%20API%20Design.md) | HTTP, JSON, SOAP/XML, REST paths and idempotency, GraphQL and N+1, API gateways, gRPC, polling, SSE, WebSockets, and WebRTC. |
| 5 | [5. Consistency Models and CAP Theorem](.Theory/5.%20Consistency%20Models%20and%20CAP%20Theorem.md) | Replication lag, strong vs. eventual vs. read-your-writes consistency, network partitions, and CAP trade-offs. |

## Labs

Labs 1, 3, and 4 take a URL shortener from requirements to a full system brief. Labs 2, 5, and 6 are runnable code experiments exploring TCP partial failure, gRPC vs. REST performance, and Redis consistency trade-offs.

| # | Lab guide | Type | Work completed | Deliverables and verification |
| - | --- | --- | --- | --- |
| 1 | [1. Requirement Teardown](.LAB/1.%20Requirement%20Teardown/README.md) | Design | Defined six functional requirements, scope decisions, three quality targets, and open questions for a URL shortener. | [requirements.md](.LAB/1.%20Requirement%20Teardown/requirements.md), [verify.ps1](.LAB/1.%20Requirement%20Teardown/verify.ps1), [verification.md](.LAB/1.%20Requirement%20Teardown/verification.md) (structural checks) |
| 2 | [2. Hello, Distributed System](.LAB/2.%20Hello%2C%20Distributed%20System/README.md) | Runnable code (Node.js TCP) | Built a TCP client and server exploring framing, acknowledgments, latency, and partial failure; recorded baseline, delay, partial-failure, and unavailable-server runs passed. | [client.js](.LAB/2.%20Hello%2C%20Distributed%20System/client.js), [server.js](.LAB/2.%20Hello%2C%20Distributed%20System/server.js), [verify.js](.LAB/2.%20Hello%2C%20Distributed%20System/verify.js), [FAILURE_LOG.md](.LAB/2.%20Hello%2C%20Distributed%20System/FAILURE_LOG.md), [verification.txt](.LAB/2.%20Hello%2C%20Distributed%20System/verification.txt) |
| 3 | [3. Whiteboard to Spec](.LAB/3.%20Whiteboard%20to%20Spec/README.md) | Design | Specified URL creation and redirects with API contracts, shared data model, request flows, and acceptance scenarios. | [system.spec.md](.LAB/3.%20Whiteboard%20to%20Spec/system.spec.md), [verify.ps1](.LAB/3.%20Whiteboard%20to%20Spec/verify.ps1), [verification.md](.LAB/3.%20Whiteboard%20to%20Spec/verification.md) (structural checks) |
| 4 | [4. System Brief - URL Shortener](.LAB/4.%20System%20Brief%20-%20URL%20Shortener/README.md) | Design | Combined URL-shortener requirements, TCP failure lessons, and system specification into a single design brief. | [system-brief.md](.LAB/4.%20System%20Brief%20-%20URL%20Shortener/system-brief.md), [verification.md](.LAB/4.%20System%20Brief%20-%20URL%20Shortener/verification.md) (manual checks) |
| 5 | [5. gRPC vs. REST in Practice](.LAB/5.%20gRPC%20vs.%20REST%20in%20Practice/README.md) | Runnable code (Node.js + benchmarks) | Implemented matching Express REST (HTTP/1.1 JSON) and gRPC (HTTP/2 Protobuf) user-lookup servers; measured payload sizes and WSL 2 `wrk`/`ghz` load-test throughput and latency. | [user.proto](.LAB/5.%20gRPC%20vs.%20REST%20in%20Practice/proto/user.proto), [rest-server.js](.LAB/5.%20gRPC%20vs.%20REST%20in%20Practice/rest-server.js), [grpc-server.js](.LAB/5.%20gRPC%20vs.%20REST%20in%20Practice/grpc-server.js), [measure-size.js](.LAB/5.%20gRPC%20vs.%20REST%20in%20Practice/measure-size.js), [verify.js](.LAB/5.%20gRPC%20vs.%20REST%20in%20Practice/verify.js), [verification.md](.LAB/5.%20gRPC%20vs.%20REST%20in%20Practice/verification.md) |
| 6 | [6. Consistency Trade-off Explorer](.LAB/6.%20Consistency%20Trade-off%20Explorer/README.md) | Runnable code (Docker Compose + Python) | Built a Redis master–replica compose setup, eventual and `WAIT 1 1000` strong-consistency samplers, and a staleness-vs.-latency scatter plotter. Automated local RESP2 TCP harness checks (6/6) passed; live Docker Compose Redis runs are pending on a Docker-enabled host. | [docker-compose.yml](.LAB/6.%20Consistency%20Trade-off%20Explorer/docker-compose.yml), [measure_eventual.py](.LAB/6.%20Consistency%20Trade-off%20Explorer/measure_eventual.py), [measure_strong.py](.LAB/6.%20Consistency%20Trade-off%20Explorer/measure_strong.py), [plot.py](.LAB/6.%20Consistency%20Trade-off%20Explorer/plot.py), [verify.py](.LAB/6.%20Consistency%20Trade-off%20Explorer/verify.py), [verification.md](.LAB/6.%20Consistency%20Trade-off%20Explorer/verification.md) |

## Verification notes

- **Design labs (1, 3, 4):** Document structure and completeness checks are recorded in each `verification.md`; runtime service behavior and quality targets remain unverified by design.
- **Runnable labs with recorded runtime evidence (2, 5):** Results in `verification.txt`, `FAILURE_LOG.md`, and `verification.md` are historical local measurements from the environments noted in those files.
- **Runnable lab pending live containers (6):** All scripts, failure paths, and PNG chart generation passed automated verification against a local TCP RESP2 master–replica harness (`verification.md`), while live Docker Redis runs (`results_eventual.csv`, `results_strong.csv`, `chart.png`) still require running `verify.py --live` on a machine with Docker Engine.
