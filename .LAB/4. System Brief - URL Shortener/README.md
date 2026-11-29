# System Brief — URL Shortener lab

Source: [4. System Brief - URL Shortener.png](../src/4.%20System%20Brief%20-%20URL%20Shortener.png).

## Task and deliverables

Combine the requirements from Lab 1, the failure observation from Lab 2, and the system specification from Lab 3 into one Markdown handoff that another engineer can use. This is a design/documentation task; no application code or deployment is required by the image.

Start with [system-brief.md](system-brief.md). It contains all six functional requirements, three quality drivers, scope, recorded failure evidence, four component responsibilities, APIs, data model, design decisions, and Mermaid diagrams. [verification.md](verification.md) records what was checked and what remains unverified.

```text
4. System Brief - URL Shortener/
  README.md          Entry point and reproduction instructions
  system-brief.md    Consolidated engineering handoff
  verification.md    Document checks and limits
```

## Starting from zero

A requirement says what must happen. A specification explains the components and interfaces that should make it happen. An observation records what actually happened in an experiment. A brief connects those three without turning a target into a measured result. A short code is like a lookup label: the database associates it with a destination URL.

```mermaid
flowchart LR
    I["Lab image and prior artifacts"] -->|Extract and reconcile| B["system-brief.md"]
    B -->|Check coverage and links| V["verification.md"]
    B -->|Future work| E["Implementation and runtime tests"]
```

The output is a reviewed design artifact. Implementation is a later stage; document checks cannot establish service performance.

## Review and reproduce

Prerequisites: a Markdown reader and optional Mermaid support. No dependencies, credentials, services, or installation are needed. From repository root `D:\.dev\.system_design_poridhi`, use PowerShell:

```powershell
Set-Location -LiteralPath 'D:\.dev\.system_design_poridhi'
Get-Content -LiteralPath '.LAB/4. System Brief - URL Shortener/system-brief.md' -Encoding UTF8
Get-Content -LiteralPath '.LAB/4. System Brief - URL Shortener/verification.md' -Encoding UTF8
```

Expected result: the brief and recorded verification are printed. Open the Markdown in a Mermaid-capable reader to view the diagrams. If diagrams appear as text, the prose and API/data tables still describe the same design.

## Assumptions and review criteria

The selected image defines the required handoff. Existing prior lab artifacts supply historical evidence and detailed proposed contracts. The brief explicitly reconciles API naming, alias validation, the recorded Windows connection reset, and the unsupported click-recording requirement. Its acceptance criteria are complete source coverage, working relative links, consistent examples/diagrams, and honest separation of requirements, proposed behavior, and measurements.

## Trace a link from creation to redirect

The brief assigns validation to the app and storage to the database. A valid `POST /api/shorten` creates a mapping and returns `201 Created` after commit; invalid input returns `400` without saving. A commit makes the change part of the database's saved state.

```mermaid
sequenceDiagram
    participant B as Browser
    participant S as Shortener
    participant W as Original website
    B->>S: GET /sale
    S-->>B: 302 with saved URL in Location
    B->>W: Request the destination page
```

The browser makes a separate request to the original website. To check the shortener's response, inspect it before following the redirect.

```mermaid
flowchart LR
    G["GET /sale"] --> D{"Database lookup result"}
    D -->|Found| R["302 with exact saved Location"]
    D -->|Checked successfully; no row| M["404 with no Location"]
    D -->|Lookup failed| F["Proposed: 503"]
```

FR-2 fails if the status is 302 but the destination is wrong. FR-3 passes if an unknown code returns 404 without a redirect; redirecting to the homepage fails both checks. A 404 for a known code also fails. If the lookup is interrupted, the app cannot tell whether the mapping exists: the brief proposes 503 to report that uncertainty.

## Keep aliases unique and handle retries

FR-4 allows a user to choose an alias. FR-5 says an already-taken alias produces `409 Conflict`: the requested alias conflicts with the current stored state. An app's preliminary availability check cannot settle a race because two requests can both see an available alias before either inserts.

```mermaid
sequenceDiagram
    participant A as Request A
    participant B as Request B
    participant D as Database
    A->>D: Insert code sale
    B->>D: Insert code sale
    D-->>A: One insert commits
    D-->>B: Other insert is rejected
```

Either request may win. The database primary key enforces uniqueness at insertion. An acceptance check sends two concurrent requests for the same alias and verifies one 201, one 409, and one unchanged winning mapping.

```mermaid
flowchart LR
    C["Duplicate key"] --> T{"Who chose the code?"}
    T -->|User chose alias| U["409; preserve original mapping"]
    T -->|App generated code| A["Generate another code and retry"]
```

The app can replace its own random choice without overriding a user preference. The brief allows five generated insert attempts in total, then proposes 503 if all collide. No attempt may overwrite an existing row.

```mermaid
flowchart LR
    C["Client"] --> L["Load balancer"]
    L --> A["App A"]
    L --> B["App B"]
    A --> D[("Shared database")]
    B --> D
```

In this proposed deployment, App B can look up a mapping committed by App A even after App A stops. That is what stateless means here: apps may use temporary memory, but saved mappings do not depend on any one app's memory. The brief's historical experiment illustrates partial failure: the client stayed alive long enough to handle a connection reset after the server was stopped. It did not test this proposed deployment.

```mermaid
sequenceDiagram
    participant C as Client
    participant A as App
    participant D as Database
    C->>A: Create short link
    A->>D: Insert mapping
    D-->>A: Commit succeeds
    A--xC: 201 response lost
```

A timeout tells the client that it didn't receive a response. It cannot tell whether the write committed. Version 1 has no idempotency guarantee for creation: a retry without an alias may add a second mapping; retrying with the same alias after commit returns 409.

## Record redirects and measure the tradeoff

FR-6 needs a separate event for every redirect, with its timestamp and client-supplied `User-Agent`. The link row stores a destination and a **creation** time. Even adding fields for the latest visit would overwrite earlier details.

```mermaid
flowchart LR
    L["One link: sale"] --> A["Event: 10:00, Browser A"]
    L --> B["Event: 10:05, Browser B"]
```

The acceptance check opens the same short link twice and verifies that both events remain. The one-table mapping design does not support this yet. The brief proposes a separate durable event store and discusses a strict policy:

```mermaid
flowchart LR
    L["Destination found"] --> S{"Click event saved?"}
    S -->|Yes| R["302 with correct Location"]
    S -->|No| F["503; no redirect"]
    R --> P["Known-code probe succeeds"]
    F --> Q["Known-code probe fails"]
```

Saving before redirect protects event recording, but an event-store outage can make otherwise valid links unavailable. It also adds work to each redirect. Functional requirements describe the response and side effects; quality targets describe how well the service delivers them. A correct 302 can still be slow. The brief targets p99 below 100 ms at 10,000 redirects per second and 99.9% availability at that load. A known-code availability probe checks both 302 and the exact saved destination; a timeout or 503 counts as a failure. For illustration, 999 correct responses out of 1,000 probes is 99.9%. These targets were not measured here.

## Transfer exercise: authorize a parcel pickup once

```mermaid
flowchart LR
    L["Locker: code, locker ID, attempt ID"] --> S["Pickup authorization service"]
    S --> D[("Shared pickup records")]
    S -->|Allow or deny| L
```

In this separate design exercise, the locker reuses an attempt ID after a timeout and generates a new ID for a new submission. The record holds the code identifier, locker ID, expiration, status, and winning attempt ID. The database atomically changes an unexpired, matching record from `PENDING` to `AUTHORIZED` and saves the attempt ID. Only one attempt can make that transition. A retry matching the winning attempt can replay Allow; an unknown code or a different attempt on a claimed code is denied.

An acceptance check saves the authorization, drops the first reply, retries with the same ID, and then submits a different ID. Expect Allow for the retry, Deny for the new attempt, and one stored authorization. Use `AUTHORIZED` because only the locker can confirm physical release. The locker must deduplicate repeated Allow replies by attempt ID before acting. This is a design exercise, not an implemented or tested service.

## Limits and takeaways

No runtime application tests, network experiments, load tests, deployment, or Mermaid rendering were performed here. No resources need cleanup. The work changes only this lab folder. The key lesson is that a useful handoff preserves evidence and exposes contradictions so the next engineer can make informed decisions.
