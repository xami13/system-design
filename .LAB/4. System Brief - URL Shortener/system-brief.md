# System Brief: URL Shortener

Source: [4. System Brief - URL Shortener.png](../src/4.%20System%20Brief%20-%20URL%20Shortener.png).

## Purpose

A user submits a long Uniform Resource Locator (URL), receives a short code, and visits that code to reach the original website. This brief combines what to build, what the network experiment taught us, and how the system should work. It is a design handoff, not an implemented or deployed service.

```mermaid
flowchart TD
    R["Requirements: behavior and quality targets"] --> B["System brief: buildable handoff"]
    N["Network observation: partial failure and latency"] --> B
    S["System specification: components, APIs and data"] --> B
```

The three inputs answer different questions: what users need, what can fail, and which components own the work.

## 1. Requirements

| ID | Required behavior | Observable acceptance check for future code |
| --- | --- | --- |
| FR-1 | Accept a long URL and return a seven-character generated code. | Valid creation returns 201, a seven-character base62 code, and a usable short URL. |
| FR-2 | Redirect a known code to its original URL with 302. | GET without following redirects returns 302 and the exact destination in Location. |
| FR-3 | Return 404 for an unknown code. | An unused code returns 404 with no Location header. |
| FR-4 | Accept an optional custom alias. | An available alias becomes the code and resolves to the submitted URL. |
| FR-5 | Reject duplicate custom aliases with 409. | Concurrent submissions for one alias produce one creation and one conflict; no overwrite. |
| FR-6 | Record timestamp and user-agent for every redirect. | One successful redirect produces one stored event with those fields. See the storage gap below. |

An HTTP status is the response result: 201 means created, 302 directs the browser elsewhere, 400 means invalid input, 404 means missing, and 409 means a conflicting alias. HTTP means Hypertext Transfer Protocol. A user-agent is client-supplied browser/software identification, not a verified person identity.

### Three quality drivers

These are source targets, not measured service results. A non-functional requirement (NFR) describes quality rather than a user action.

| Driver | Metric | Target | Load |
| --- | --- | --- | --- |
| Latency | Redirect time | p99 < 100 ms | 10,000 redirects/second |
| Availability | Endpoint uptime | 99.9% | Same load |
| Durability | Link data retained without loss | 99.999999999% | 100 writes/second |

p99 is the 99th-percentile duration: the boundary at which approximately 99% of observations are at or below that duration. Availability means the endpoint works when checked; durability means acknowledged mappings remain intact. They are different promises.

For a buildable measurement plan, adopt Lab 1's proposed interpretation: measure server request-to-response latency under 30 minutes of representative load, correct redirect probes over a 30-day month, and annual retention of acknowledged mappings. Probe failures include timeouts and wrong destinations. Restore drills and checksums provide recovery evidence; they do not statistically prove eleven nines of durability. No load test, availability window, or durability measurement was performed for this brief.

### Scope

- In: shortening, redirecting, optional custom aliases, and basic click recording.
- Out for version 1: login, custom domains, expiry, QR codes, and spam detection. The specification also excludes deletion and authentication.
- Stretch: bulk comma-separated values (CSV) import, metadata retrieval, and analytics retrieval.

Recording events is required; an analytics read API is stretch. Those are distinct capabilities.

## 2. Observed failure mode

Two independent Node.js processes talked over Transmission Control Protocol (TCP), one client and one server. The source image describes a server killed with SIGKILL while the client remained alive, noticed the socket closing, logged `line closed`, and exited cleanly. It reports roughly 1–3 ms baseline round-trip time (RTT) and roughly 200 ms with an added 200 ms server delay. RTT measures the request-and-reply trip, not just network propagation.

The repository's [actual failure log](../2.%20Hello,%20Distributed%20System/FAILURE_LOG.md) records a Windows run on 9 October 2026, Asia/Dhaka. Baseline RTTs were 1.07, 0.8, and 1 ms; delayed RTTs were 202.71, 202.5, and 202.28 ms. After forced server termination, the client handled `ECONNRESET`, logged `line closed`, cleared timers, and deliberately exited with code 1. This was handled failure, not the source example's zero exit. These are historical measurements, not a rerun for this task.

```mermaid
sequenceDiagram
    participant C as Independent client
    participant S as Server
    participant X as Experiment controller
    C->>S: Message
    S-->>C: Acknowledgment after configured delay
    X->>S: Force termination
    Note over C,S: Server stops while client is still alive
    S--xC: Connection reset observed in recorded Windows run
    C->>C: Handle error, log closure, clear timers, exit 1
```

This is partial failure: one participant stops while another continues long enough to observe the broken connection. A reset alone does not prove the remote process was killed; the controller's action establishes that cause here.

### Consequences for the design

- A reachable peer is not guaranteed to stay reachable. Use bounded connection/request timeouts and report failures honestly.
- Network and processing time consume the same latency budget. A 200 ms processing delay alone exceeds the 100 ms target; the local TCP experiment does not measure production redirect latency.
- Keep mapping state in the shared database. Another healthy app can handle a later request using committed data. Load-balancer health checks and multiple app instances are deployment requirements for failover, not capabilities proved by the diagram.
- A lost response leaves a write outcome uncertain. Do not blindly replay creation requests: a retry without an alias can create another mapping. An alias retry after a committed write returns 409. Version 1 has no idempotency contract that deduplicates retries.

## 3. System specification

### Four component responsibilities

```mermaid
flowchart LR
    C["Client: browser"] -->|HTTPS request| L["Load balancer: TLS and routing"]
    L -->|Forward request| A["App server: stateless business logic"]
    A -->|Insert or look up code| D[("Database: links table")]
    D -->|Committed row or lookup result| A
    A -->|HTTP response| L
    L -->|HTTPS response| C
```

The client submits and opens links. The load balancer provides a public entry point, terminates Transport Layer Security (TLS, HTTPS encryption), and routes requests. The app validates inputs and applies the rules. The database retains mappings. Stateless means no business state must survive in one app's local memory between requests; temporary variables and database connections are still allowed. Scaling apps does not remove a shared database or load-balancer failure risk.

### API contract

An Application Programming Interface (API) defines how software asks for work. JSON means JavaScript Object Notation, the request/response data format used here. The detailed [Lab 3 specification](../3.%20Whiteboard%20to%20Spec/system.spec.md) supplies the proposed field and validation rules below. Examples use the configured public origin `https://shortener.example`.

| Request | Input | Success | Expected errors |
| --- | --- | --- | --- |
| POST /api/shorten | JSON long_url; optional custom_alias | 201 JSON containing short_url and code | 400 invalid input; 409 alias taken; proposed 503 on storage failure or exhausted code retries |
| GET /:code | Code in path | 302 with Location set to stored long_url | 404 missing; proposed 503 on database failure |
| GET /api/links/:code | No body; stretch | Proposed 200 metadata | 404 missing |
| GET /api/links/:code/analytics | No body; stretch | Proposed 200 click data | 404 missing; requires event storage |

Creation example:

```json
{"long_url":"https://example.com/articles/design?chapter=1","custom_alias":"design-notes"}
```

```json
{"short_url":"https://shortener.example/design-notes","code":"design-notes"}
```

Without an alias, an example generated code is `aB3x9zQ`. An alias need not be seven characters. Proposed validation follows Lab 3: absolute HTTP/HTTPS URL with a host, no credentials or control characters; alias matching `[A-Za-z0-9_-]{1,32}` with `api` reserved. Reject malformed JSON and non-string fields. Do not fetch destinations to validate them. Bind SQL values as parameters, rather than building queries from user text.

Lab 1 used `/shorten`, `url`, and `alias`; this brief adopts Lab 3 and the selected image's `/api/shorten`, with `long_url` and `custom_alias`. Lab 1's 2,048-character URL limit is retained as an explicit proposed limit. Lab 3's alias rules supersede Lab 1's different character/reserved-name policy for this handoff. Earlier files are not changed.

### Mapping data model

| Column | Type | Constraint | Meaning |
| --- | --- | --- | --- |
| code | VARCHAR(32) | Primary key; case-sensitive | Seven random base62 characters or custom alias |
| long_url | TEXT | NOT NULL | Original validated URL |
| created_at | TIMESTAMP | NOT NULL; database clock | Creation time; use UTC convention |

A primary key uniquely identifies a row. Base62 uses `A-Z`, `a-z`, and `0-9`: seven positions allow `62^7 = 3,521,614,606,208` combinations, about 3.5 trillion. Random generation can still collide. Make insertion atomic with a unique constraint; regenerate a random code on conflict, but return 409 for a custom alias conflict. Adopt Lab 3's maximum of five generated insert attempts, then 503. Never overwrite another mapping. A database-generated timestamp avoids trusting the client's clock, but still requires database clock configuration.

```mermaid
erDiagram
    LINKS {
        varchar32 code PK
        text long_url
        timestamp created_at
    }
```

Every mapping is one row; aliases and random codes share the same namespace. There is no separate alias table.

### Shorten: write flow

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Load balancer
    participant A as App server
    participant D as Database
    C->>L: POST /api/shorten
    L->>A: Forward long_url and optional custom_alias
    A->>A: Validate input and choose code
    alt Invalid input
        A-->>L: 400
        L-->>C: 400
    else Valid input
        A->>D: Atomic INSERT code and long_url
        alt Commit succeeds
            D-->>A: Saved mapping with database time
            A-->>L: 201 with short_url and code
            L-->>C: 201
        else Custom alias conflict
            D-->>A: Unique constraint conflict
            A-->>L: 409
            L-->>C: 409
        else Generated collision or storage failure
            D-->>A: Conflict or failure
            Note over A,D: Retry generated collisions up to five attempts; return 201 after commit or 503 on exhaustion/failure
        end
    end
```

The app returns success only after storage commits. Short URLs use the trusted configured public origin, not an untrusted request host. A crash after commit but before the response can leave a valid mapping that the client has not seen.

### Redirect: read flow

```mermaid
sequenceDiagram
    participant C as Browser
    participant L as Load balancer
    participant A as App server
    participant D as Database
    participant O as Original website
    C->>L: GET /design-notes
    L->>A: Forward code
    A->>D: Look up long_url by code
    alt Found
        D-->>A: Original URL
        Note over A,D: FR-6 requires click persistence; storage decision remains open
        A-->>L: 302 with Location and no-store
        L-->>C: 302 with Location and no-store
        C->>O: Separate destination request
    else Missing
        D-->>A: No row
        A-->>L: 404
        L-->>C: 404
    else Database unavailable
        D-->>A: Failure
        A-->>L: 503
        L-->>C: 503
    end
```

The browser follows Location itself; the shortener does not serve the destination's page. A 302 is a temporary redirect. The added `Cache-Control: no-store` policy avoids storing the redirect response; status 302 alone does not guarantee that every visit reaches the server. The destination website may independently be unavailable.

## 4. Decisions, gaps, and acceptance gate

| Decision | Reason / consequence |
| --- | --- |
| Stateless app, shared persistent database | Later requests can use another app; interrupted writes still need explicit retry semantics. |
| Single links table | Small mapping design; insufficient for FR-6 events. |
| Seven random base62 characters | Large namespace with mandatory collision handling, not a security secret. |
| Optional custom aliases | Human-readable links with atomic duplicate rejection. |
| 302 instead of 301 | Matches the source contract and leaves room for later analytics behavior; an analytics implementation is still needed. |
| No delete or authentication in v1 | Small core scope; public exposure still needs a separate abuse/privacy review. |

**Unresolved click-storage requirement:** `links(code, long_url, created_at)` cannot retain a timestamp and user-agent for each redirect. The source combines FR-6 with a one-table mapping spec without supplying that missing mechanism. Do not claim that the schema satisfies FR-6. A proposed extension is a durable click-event store containing code, timestamp, and user-agent; choosing it would extend the specified storage design. Before implementation, agree on event retention, access, counting semantics, and what happens if event storage fails. If every returned redirect must be recorded, a proposed policy is to require a durable event write before returning 302 and return 503 on event-write failure. That policy adds latency and can reduce availability; it is not an observed or approved implementation. Recording a redirect response also does not prove the destination loaded or that a unique human clicked.

Additional acceptance gates: invalid input inserts nothing; a forced random-code collision never overwrites a row; another app resolves a committed link after an app restart; database failure returns 503 rather than false 404; persistent database restart retains mappings; repeated creation follows the retry boundary above. Run load and failure tests only after code and deployment exist. Resolve click storage and its latency/availability impact before calling FR-6 complete.

This brief covers requirements, the observed network failure, four components, creation and redirect flows, the main and stretch APIs, and the mapping table. It is ready for design review and core mapping implementation; click recording and production quality guarantees remain explicit engineering work.
