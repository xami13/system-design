# Requirement Teardown Lab

## Task and deliverables

Source: [1. Requirement Teardown.png](../src/1.%20Requirement%20Teardown.png).

The starting request is â€œBuild me a URL shortener like bit.ly.â€ A URL (Uniform Resource Locator) is a web address. A shortener stores a long address under a small code, like a coat-check ticket pointing to a coat. Unlike a physical ticket, many people can use the same code.

The image asks us to turn this vague request into a compact `requirements.md`: extract testable actions, cut scope into In / Out / Stretch, choose exactly three measurable quality drivers, and keep open questions. This is a requirements lab; its completed product is the plan, with acceptance checks for a future implementation.

| File | Responsibility |
| --- | --- |
| [requirements.md](requirements.md) | Compact v1 contract, six functional requirements, eight scope rows, three quality drivers, six questions. |
| [verify.ps1](verify.ps1) | Repeatable checks of document structure, counts, links, and sentence format. |
| [verification.md](verification.md) | Actual verification evidence and limits. |
| README.md | Beginner explanation, diagrams, walkthrough, and review guidance. |

## Starting from zero

The README explains the plan, the script checks selected document properties, and the evidence file records historical results.

```mermaid
flowchart LR
    A["Idea: build a URL shortener"] -->|Define the plan| B["requirements.md"]
    R["README.md"] -->|Explains| B
    B -->|Check document structure| C["verify.ps1"]
    C -->|Recorded results| D["verification.md"]
```

There is no runnable shortener here. A plan, a document checker, and a working application's tests are different artifacts.

A **requirement** states what must be true. A **functional requirement (FR)** describes an action: â€œreturn a short code.â€ A **non-functional requirement (NFR)** describes a quality: â€œrespond within a measured time under a stated load.â€ **Scope** is the boundary of the work; **v1** means the first version. An **acceptance check** tells a reviewer how to decide whether a requirement is met.

An **API (Application Programming Interface)** is the contract programs use to talk. **HTTP (Hypertext Transfer Protocol)** carries web requests and responses. `POST` submits data; `GET` requests data. `/:code` means replace `:code` with an actual code. **JSON (JavaScript Object Notation)** is a text format for named data fields. An **alias** is a code the user chooses.

HTTP status codes summarize an outcome: `201` created, `302` redirect, `400` invalid input, `404` missing resource, and `409` conflict. A redirect response's `Location` header tells the browser where to go next. It does not fetch the destination page on the user's behalf.

## From vague idea to a contract

This diagram shows the requirements engineering workflow, rather than deployed software.

```mermaid
flowchart TD
    P["Vague URL shortener prompt"] -->|Extract actions| F["Functional requirements and checks"]
    P -->|Choose quality priorities| N["Three measurable NFRs"]
    P -->|Set boundaries| S["In, Out, Stretch"]
    P -->|Expose uncertainty| Q["Open questions and interim assumptions"]
    F -->|Combine| D["requirements.md"]
    N -->|Combine| D
    S -->|Combine| D
    Q -->|Combine| D
    D -->|Review checklist| V["Clear plan for v1"]
```

Read each arrow as a piece of thinking that contributes to the plan. The three rules from the image are: **testable** (observable results), **scoped** (explicit exclusions), and **driver-aware** (the top needs guide later design).

1. Write the problem without choosing a framework or cloud service.
2. Split actions into short statements. Custom alias creation and duplicate rejection have separate checks because either can fail independently.
3. Choose scope. â€œOutâ€ means deferred; â€œStretchâ€ means optional after every In item works.
4. Choose exactly three NFR drivers, each with a metric, target, load, and measurement method.
5. Combine the result into the compact document and keep at least three open questions.
6. Review every checklist item, then correct ambiguous statements.

The source's full example lists ten scope rows, while its guidance suggests five to eight. Our eight rows group related features and retain all example decisions: shortening, redirects, analytics, aliases, accounts, domains, expiry, QR codes, spam detection, and CSV (Comma-Separated Values) import.

This decision diagram explains how to assign a scope bucket.

```mermaid
flowchart TD
    F["Candidate feature"] -->|Ask| C{"Needed for agreed v1 journey?"}
    C -->|Yes| I["In: required now"]
    C -->|No| O{"Useful after all In work is done?"}
    O -->|Optional small extension| S["Stretch: bulk CSV import"]
    O -->|Defer deliberately| X["Out: accounts, domains, expiry, QR, classifier"]
```

The scope table records a reason for each choice so a later version can revisit it. An excluded abuse classifier does not settle the separate question of safe public operation.

Custom aliases are In, accounts are Out, and bulk CSV import is Stretch. Do not start bulk import while required aliases remain unfinished. Stretch can still be added to v1 after all In work is complete; it does not necessarily require a separate version.

## Walk through the planned behavior

### Requirements and observable checks

FR-1 promises exactly seven characters for a generated code. `Ab3xY7q` has seven; `Ab3xY7` has six and fails that check. Custom aliases have their own length rules.

```mermaid
flowchart LR
    U["Valid URL: https://example.org/guide"] -->|Submit| S["Shortener creates code"]
    S -->|Inspect output| C["Seven-character code and usable short link"]
```

An acceptance check connects an input, an action, and an observable result. The response includes a code and a short link. Length alone is insufficient: the short link must lead to the exact original address. Even the right domain with the wrong page, such as `/pricing` instead of `/guide`, fails FR-2.

A **mapping** is the stored connection between a code and its URL. The code is a lookup label; it need not contain the destination itself.

| Code | Original URL |
| --- | --- |
| `Ab3xY7q` | `https://example.org/guide` |

```mermaid
flowchart LR
    A["Visit s.example/Ab3xY7q"] -->|Look up code| B["Stored mapping"]
    B -->|Find original URL| C["Redirect to example.org/guide"]
```

If creation reports success without storing this connection, a later lookup cannot find the expected destination. Store the mapping before reporting successful creation.

### Missing codes and protected aliases

A missing mapping gives `404` without a destination. Sending users to a random website would hide the missing code and violate their intent.

```mermaid
flowchart TD
    A["Visit a short code"] -->|Look up mapping| B{"Code exists?"}
    B -->|Yes| C["302: redirect to exact stored URL"]
    B -->|No| D["404: no destination"]
```

A custom alias is a user-chosen code, such as `menu`. If it already points to Restaurant A, Restaurant B cannot claim it. Rejecting the new request preserves Restaurant A's mapping; it does not delete it.

```mermaid
flowchart TD
    A["Request alias menu"] -->|Reserve alias| B{"Already taken?"}
    B -->|No| C["201: create requested mapping"]
    B -->|Yes| D["409: reject request"]
    D -->|Preserve existing mapping| E["menu still points to Restaurant A"]
```

FR-5's check must inspect both the conflict response and the unchanged original destination. A separate preliminary lookup is insufficient under concurrent requests; the eventual implementation needs an atomic uniqueness operation.

### Trace requirements to responsibilities

These rows specify future behavior in `requirements.md`, not existing application code.

| Requirement | Data and interface | Responsibility | Observable check |
| --- | --- | --- | --- |
| FR-1 | URL/code mapping; `POST /shorten` | Validate, allocate unused code, persist before success | 201, seven-character generated code, usable short link |
| FR-2 / FR-3 | Mapping; `GET /:code` | Find exact destination or report absence | 302 with exact Location, or 404 without Location |
| FR-4 / FR-5 | Alias/mapping; `POST /shorten` with alias | Reserve alias without overwriting | Chosen alias works; duplicate gives 409 and preserves original URL |
| FR-6 | Timestamp, user-agent, count; redirect and analytics interfaces | Record successful redirect and update aggregate | Event fields present; count increases within one second |

### Complete interaction

Assume a user sends `{"url":"https://example.org/guide"}` to `POST /shorten`. The service validates the address, chooses an unused code such as `Ab3xY7q`, persists the mapping, and returns `201` with `code` and `short_url`. A successful creation must not acknowledge a mapping that has not been stored.

The sequence below illustrates the future API behavior defined by FR-1, FR-2, FR-3, and FR-6. These are logical responsibilities, not selected services or implemented code.

```mermaid
sequenceDiagram
    participant U as User browser
    participant A as Shortener API
    participant M as Mapping store
    participant E as Click event processing
    U->>A: POST /shorten with long URL
    A->>M: Save unused code and URL
    M-->>A: Persistence confirmed
    A-->>U: 201 with code and short_url
    U->>A: GET /Ab3xY7q
    A->>M: Look up code
    M-->>A: Original URL or missing
    alt Known code
        A->>E: Record timestamp and user-agent
        A-->>U: 302 with Location and no-store
        E->>E: Update aggregate within one second
    else Unknown code
        A-->>U: 404 without Location
    end
```

After `302`, the browser makes a separate request to the destination. The destination's speed is outside the server redirect latency measurement. For an alias, the same flow uses the requested code; the store must reserve it atomically, meaning two competing requests cannot both claim it. The loser receives `409`; the first mapping stays intact.

An event records a redirect served by the shortener, not proof that a human read the destination. Browser prefetching and bots can also generate requests. The **user-agent** is a client-supplied description of the browser or program; it is not a trustworthy identity.

## Understand the three drivers

An NFR describes how well an action must work. Testing one visitor's speed cannot demonstrate the target at 10,000 redirects per second; measurements must use the specified load.

```mermaid
flowchart LR
    N["Redirect latency requirement"] --> M["Metric: response duration"]
    N --> T["Target: p99 below 100 ms"]
    N --> L["Load: 10,000 redirects per second"]
    N --> C["Check: measure during load test"]
```

The four branches make the target measurable rather than merely calling the system fast.

**Latency** is elapsed time. A **percentile** describes a position in a sorted set of measurements: p99 below 100 milliseconds means approximately 99% of recorded durations fall below that threshold. It is not an average or a guarantee about every request. The plan specifies 10,000 redirects per second, a 30-minute test, and representative hot/cold codes; hot codes are frequently requested, cold codes are rarely requested. A **histogram** groups durations into ranges so percentiles can be calculated. Do not drop failed requests to make a graph look faster.

**Availability** asks whether the correct response can be obtained. A **synthetic probe** is an automated request made to check the service. Three probing regions are three observer locations, not a requirement to deploy the application in three regions. At 99.9% over 30 days, the failure-time equivalent is `30 Ã— 24 Ã— 60 Ã— 0.001 = 43.2 minutes`. Scheduled probes sample availability; request-level measurements would add useful evidence later.

**Durability** asks whether stored data survives over time. An available service can still return the wrong mapping after losing data. A **checksum** is a value calculated from data to help detect changes. A disaster recovery drill restores a backup and checks both content and record counts against what should exist. It must account for writes acknowledged after a backup, through a suitable recovery mechanism.

The image proposes `99.999999999%` durability and associates it with S3 (Amazon Simple Storage Service). We retain the number as a planning target and do not choose a provider or claim that object-storage durability automatically applies to an application's mappings. Eleven nines cannot be demonstrated by a small lab or a quarterly restore; recovery exercises validate a different, useful property.

This diagram connects each measurement to a possible later design choice.

```mermaid
flowchart LR
    L["Latency at stated load"] -->|May motivate| C["Cache frequently read mappings"]
    A["Availability under load"] -->|May motivate| R["Redundant serving capacity"]
    D["Mapping durability"] -->|May motivate| B["Durable writes and recoverable backups"]
```

A **cache** keeps frequently used data nearby for faster reads, but needs rules for freshness. Redundancy keeps another component ready, but adds cost and coordination. Backups help recovery, but do not make a broken endpoint immediately available. These are illustrative options; requirements should guide the eventual choice rather than prescribe it prematurely.

## Assumptions, failures, and open questions

Availability requires a correct result, not merely a powered-on server or a quick response. This is the planned known-code probe:

```mermaid
flowchart TD
    A["Automated check visits known code"] --> B{"Correct redirect received?"}
    B -->|Yes| C["Successful check"]
    B -->|Timeout, error, wrong destination| D["Failed check"]
```

Durability concerns keeping the saved connection intact across time and failures:

```mermaid
flowchart LR
    A["Saved mapping: menu to Restaurant A"] -->|System restarts| B["Mapping survives"]
    B -->|User visits menu| C["Restaurant A still opens"]
```

If the server runs but permanently loses yesterday's mappings, durability has failed. Requests for those mappings may also fail availability checks. The two qualities can fail together.

The original prompt does not specify code length, alias syntax, response formats, retention, or load. The image supplies example behaviors and targets; `requirements.md` adopts them and marks additional choices as proposed. Interim answers let an engineer build a coherent lab version while keeping product decisions visible.

| Situation | Required or proposed response |
| --- | --- |
| Unknown short code | 404; do not create a click event. |
| Duplicate alias, including concurrent submissions | 409 for the losing request; do not overwrite. |
| Invalid URL or alias | Proposed 400; do not store a mapping. |
| Random generated code collides | Proposed retry using another unused code. |
| Mapping persistence fails | Do not acknowledge creation; concrete error/retry policy belongs to implementation design. |
| Analytics processing is delayed or unavailable | FR-6's one-second check fails; a later implementation needs reliable event delivery and bounded retries. |

The image's early FR-3 example mentions 404 within 10 ms, but its final example only requires 404. We follow the final example and the three chosen drivers rather than silently adding a fourth speed target. Likewise, `302` alone is not an absolute prohibition on caching; the proposed contract explicitly supplies `Cache-Control: no-store`.

No login is included. The proposed analytics endpoint exposes aggregate counts only; raw user-agents and timestamps need protected access in an implementation. Rate limits, abusive links, privacy retention, and deletion policy remain review topics before a public launch. This lab makes no external network calls and provisions no resources.

## Reproduce the document checks

Prerequisite: Windows PowerShell, already available in this environment. No package installation, server, credentials, or cloud account is needed.

Run these commands from the repository root:

```powershell
Set-Location -LiteralPath 'D:\.dev\.system_design_poridhi\.LAB\1. Requirement Teardown'
Get-Content -LiteralPath .\requirements.md
.\verify.ps1
```

Expected: a PASS summary with six FRs, eight scope rows, three NFRs, six open questions, and fewer than 80 lines. If PowerShell policy blocks the script, review its contents and run `powershell -NoProfile -ExecutionPolicy Bypass -File .\verify.ps1` for that process; it does not change the machine policy.

The verifier checks document properties, not future service behavior. Review the acceptance column manually: each check must have an input and observable result. For a future implementation, run checks against its API, exercise duplicate aliases concurrently, and perform the specified load and recovery experiments. No API implementation or runtime test results are supplied by this requirements task.

For print review, open `requirements.md` in a Markdown viewer and inspect its print preview on A4 landscape with narrow margins. Fewer than 80 source lines is the image's compactness heuristic; physical page count depends on the renderer, font, and table wrapping and has not been verified here. Do not reduce text below readable size just to satisfy a page count.

## Completion and learning checks

### What the verification evidence means

```mermaid
flowchart LR
    A["verify.ps1"] -->|Checks document structure| B["requirements.md"]
    C["Future service tests"] -->|Check actual behavior| D["Working URL shortener"]
```

The script checks headings, counts, row fields, simple sentence patterns, numeric target/load text, and file existence. It cannot judge the complete design or prove runtime behavior. The PASS recorded on 2026-10-08 is historical evidence, not a new execution. A meaningful-looking acceptance sentence can pass its length check while still needing human review.

The README and `verify.ps1` use the same local source image under `../src/`. The source check requires that image, which is intentionally ignored by Git and may be absent in a public clone.

### Transfer exercise: a bookmark service

The independent exercise applies the same method to saving a URL under a name and retrieving it later. This is a separate proposed system, not an added URL-shortener feature.

| Plan element | Worked proposal and refinement |
| --- | --- |
| Functional requirements | Split saving a URL under a unique name and retrieving it by name into separate, independently testable actions. |
| Acceptance check | Save `GitHub` with `https://github.com`; retrieve `GitHub` and verify the exact original URL. |
| In / Out | In: manual saving and name lookup. Out: automatic tagging and scraping page titles. |
| NFR metric / target | Retrieval API latency, p95 below 200 ms; roughly 95% of measured durations below that threshold. |
| NFR load / measurement | 500 requests/s measured with a load test. Suggested refinement: sustain that load for 15 minutes; this duration was proposed during review. |
| Stored data | `id`, `user_id`, `name`, `url`, `created_at`. |
| Save interface | `POST /bookmarks` with JSON fields `name` and `url`. |
| Retrieve interface | `GET /bookmarks/{name}` returns the bookmark object. |
| Duplicate behavior | Reject duplicate names for the same user with `409 Conflict`; verify the original bookmark remains unchanged. |

The proposal needs a defined way to identify the current user, since requests do not include `user_id`. Enforce uniqueness on the pair `(user_id, name)` atomically so two simultaneous saves cannot both claim the same name. Also decide whether `GitHub` and `github` are equal names. These are open design refinements, not implemented behavior.

The transferable lesson is to connect each promise to stored data, an interface, a responsible component, and an observable check, including failure cases. A well-shaped document is a starting point for building and testing, not evidence that the application already works.

See [verification.md](verification.md) for the actual evidence. Source-relative links keep the folder portable. Mermaid syntax and names were reviewed; graphical rendering was not tested. No cloud cleanup is needed. The inspection crops used to read the source are retained in `_inspection/` as local reading aids and are not deliverables required by the image.

- What separates FR from NFR? An FR is an action; an NFR is a measurable quality under specified conditions.
- Why include load? The same speed target is much harder at 10,000 requests/s than at ten.
- Does a successful restore prove eleven-nines durability? No; it demonstrates that the tested backup can be recovered.
- Why keep unanswered questions? They make uncertainty visible instead of hiding decisions inside later code.
- Is Stretch promised in v1? No; all In items come first.

