# 3. Whiteboard to Spec

Turn a rough URL-shortener drawing into a written plan that another engineer can review and build. A short link is like a small label on a parcel: the database remembers the full destination behind that label. Unlike a parcel, a browser follows an HTTP redirect to request the destination itself.

Source: [3. Whiteboard to Spec.png](../src/3.%20Whiteboard%20to%20Spec.png). The local lab image is intentionally ignored by repository policy, so this source link requires the local course image.

## Deliverables and task requirements

Start with [system.spec.md](system.spec.md), the actual deliverable. It covers all four components, creation and redirect flows, all four API routes (two core and two stretch), typed database columns, design decisions, explicit exclusions and observable acceptance checks. This is a specification lab: application code and running infrastructure are not requested by the image.

```text
3. Whiteboard to Spec/
  README.md          Beginner guide and reproduction instructions
  system.spec.md     Reviewable system contract and Mermaid diagrams
  verify.ps1         Local structural checks, no service calls
  verification.md   Recorded evidence and review limits
  _inspection/      Ignored crops used to read the source image
```

The source asks whether a new engineer could redraw the four boxes, whether four API requests/responses are listed, whether the schema has types, whether both core flows are shown, whether exclusions are explicit, and whether the redirect status is 302. The deliverable provides evidence for each; recall by a new human reader still requires a human exercise.

## Starting from zero

| Term | Meaning in this lab |
| --- | --- |
| System specification | A written agreement about parts, behavior and boundaries before coding. |
| Client | Browser or phone that sends requests. |
| Load balancer | Front door that forwards a request to an app server. |
| App server | Program that validates, creates and looks up links. |
| SQL database | Durable structured storage queried using Structured Query Language. |
| API | Application Programming Interface: a defined way to request behavior. |
| HTTP status | Number describing the outcome: 201 created, 302 redirect, 400 bad input, 404 absent, 409 conflict, 503 unavailable. |
| Header | Response metadata; `Location` tells the browser the destination. |
| Primary key | Unique row identifier; here the short code or custom alias. |
| Stateless server | Server does not need local remembered link data between requests. |

No database installation, account, credential or application dependency is needed to read or verify these artifacts. PowerShell is needed for the provided structural checker. A Markdown viewer with Mermaid support is useful but optional.

## From sketch to contract

The learning path is requirements → component responsibilities → create/open flows → failures and verification → an independent design. Each step adds detail needed by the next; the library exercise below applies the same method in another domain.

```mermaid
flowchart LR
    R["Requirements"] --> C["Component responsibilities"]
    C --> F["Create and open a link"]
    F --> E["Failures and verification"]
    E --> P["Independent design"]
```

```mermaid
flowchart TD
    W["Whiteboard: four boxes and arrows"] -->|Name responsibilities| C["Components"]
    W -->|Trace create and visit| F["Data flows"]
    W -->|Specify requests and outcomes| A["API contracts"]
    C --> S["system.spec.md"]
    F --> S
    A --> S
    S -->|Review schema, scope and failure cases| V["Acceptance checks"]
```

A box needs a responsibility, an arrow needs a message, and an API needs an observable outcome. For example, “save a link” becomes: validate `long_url`, select a code, commit a database insert, then return 201. “Open a link” becomes: select the saved destination, return 302 with Location, or return 404 when absent.

### A short code is a lookup name

A URL shortener does not squeeze the destination address into seven characters. It creates a short identifier and stores a **mapping**, an association between that identifier and its destination. Without the mapping, a later lookup cannot recover the destination; this design returns 404 for an unknown code.

```mermaid
flowchart LR
    S["Short code: aB3x9zQ"] -->|Stored mapping| L["https://example.com/article"]
```

The name after the short-link domain determines which mapping is requested. These examples are separate records:

| Short name (`code`) | Destination (`long_url`) |
| --- | --- |
| `aB3x9zQ` | `https://example.com/article` |
| `summer-sale` | `https://example.com/discounts` |

```mermaid
flowchart LR
    A["shortener.example/aB3x9zQ"] -->|Look up aB3x9zQ| B["https://example.com/article"]
    C["shortener.example/summer-sale"] -->|Look up summer-sale| D["https://example.com/discounts"]
```

The word `code` means the short name used to find a destination, not programming code. A generated name and a user-chosen alias do the same lookup job.

## Architecture and a complete example

The designed path is browser → load balancer → stateless app → SQL database, with responses returning through the same front door. There is one app in v1; adding apps later preserves the public URL because they share storage. The specification contains the architecture, write sequence, read sequence and data-model diagrams.

```mermaid
flowchart LR
    C["Browser"] -->|Send request| L["Load balancer"]
    L -->|Forward request| A["App server"]
    A -->|Save or look up mapping| D[("Database")]
```

The app decides what to save and how to respond. The database owns the lasting mapping; the load balancer forwards requests rather than storing link records.

1. The browser sends `POST /api/shorten` with `long_url` set to `https://example.com/very/long/path` and alias `my-link`.
2. The load balancer accepts HTTPS, terminates TLS encryption and forwards the request.
3. The app validates the URL and alias. It inserts `code=my-link` and the URL into `links`; the database supplies `created_at`.
4. After commit, the app returns 201 and `https://shortener.example/my-link`. There is no row before successful persistence to rely on.
5. Opening that link sends `GET /my-link`. The app looks up the same `code` column.
6. It returns 302 with the saved URL in Location. The browser makes a separate destination request. The shortener never downloads that website for the user.

The `shortener.example` origin and timestamps are examples, not a deployed address or measured result. The sample SQL in the spec describes a schema; it is not an installed database. The future runtime must configure code comparison and UTC timestamps correctly.

### Shared storage and stateless apps

A stateless app needs no locally remembered link mappings between requests. It still uses memory for temporary work. After an app restart, committed mappings remain in the persistently configured database.

```mermaid
flowchart LR
    A["App server A"] -->|Save my-link mapping| D[("Shared database")]
    B["App server B"] -->|Look up my-link mapping| D
```

Server B can read a mapping that server A committed because both access the same data. Contrast that with separate databases that do not copy records to each other:

```mermaid
flowchart LR
    A["Server A"] --> D1[("Database A: my-link exists")]
    B["Server B"] --> D2[("Database B: my-link missing")]
```

In that hypothetical design, a lookup through B returns 404 despite the record existing in A. Shared storage avoids that inconsistency in this lab's design; it does not make the database immune to failure.

### Creation is a request and a promise

An API contract defines what the caller sends and what outcome it can observe. `POST /api/shorten` asks to create a link. Its JSON request body supplies the data:

```json
{"long_url":"https://example.com/very/long/path","custom_alias":"my-link"}
```

```mermaid
flowchart LR
    C["Browser sends long URL and optional alias"] --> A["App validates input"]
    A --> D["Database saves mapping"]
    D --> R["201 Created and short link"]
```

Return 201 only after the insert **commits**, meaning the database confirms the save. Otherwise a storage error could leave the caller with a promised link that cannot resolve. A successful response includes the short URL, code, destination and database creation time, as specified in `system.spec.md`.

### Redirect means the browser makes another request

Opening `https://shortener.example/my-link` sends `GET /my-link`. `GET` requests a resource; `:code` in the documented route is a placeholder replaced by the actual short name. A successful lookup returns:

```http
HTTP/1.1 302 Found
Location: https://example.com/very/long/path
Cache-Control: no-store
```

```mermaid
sequenceDiagram
    participant B as Browser
    participant S as Shortener
    participant W as Destination website
    B->>S: GET /my-link
    S-->>B: 302 with Location
    B->>W: Request the original URL
    W-->>B: Website content
```

302 indicates a temporary redirect; the Location header carries the destination. The browser fetches that website's content. A 302 pointing to the wrong destination fails the requirement even though its status is correct.

### Three columns, three responsibilities

A table is a collection of records; a **row** is one record. The `links` table stores:

| Column | Type | Responsibility |
| --- | --- | --- |
| `code` | `VARCHAR(32)` | Unique lookup name; generated code or custom alias |
| `long_url` | `TEXT` | Destination address |
| `created_at` | `TIMESTAMP` | Date and time of creation, supplied by the database |

```mermaid
flowchart LR
    G["App generates aB3x9zQ: 7 characters"] --> C["code column: VARCHAR(32)"]
    A["User chooses summer-sale: 11 characters"] --> C
    C -->|Find matching row| R["Read long_url and, when needed, created_at"]
```

`VARCHAR(32)` permits text up to 32 characters; it does not require exactly 32. Seven-character generated codes and longer aliases share that column. `summer-sale` would not fit in `VARCHAR(7)`. The source image inconsistently shows both widths; the spec uses 32 to support aliases.

```mermaid
flowchart LR
    A["App sends code and long_url"] --> D["Database saves row"]
    D --> T["Database fills created_at"]
    T --> R["App returns the saved creation time"]
```

The schema's `DEFAULT CURRENT_TIMESTAMP` fills creation time when omitted from the insert. A phone clock two days ahead must not change it. The database clock provides a common time source, but still needs correct configuration; the spec requires UTC handling.

## Design reasoning and assumptions

One table avoids unnecessary joins. A unique key makes alias collisions safe even when requests arrive together. Seven random base62 characters give a large namespace, but do not eliminate collisions or make links private. Stateless apps ease scaling, but the shared database remains a dependency.

The image supplies 201/400/409 creation, 302/404 redirect, optional aliases, SQL storage and the two stretch routes. Added choices include HTTP/HTTPS-only input validation, an alias character policy and reserved `api`, five generated-code attempts, 503 for unavailable storage, no automatic POST retry, trusted public-origin configuration, and `Cache-Control: no-store`. They make otherwise unspecified edge cases reviewable; they are not quoted course requirements.

Metadata and analytics are future contracts. The source's sample metadata has a click count, but its three-column schema cannot store clicks. The spec explicitly leaves event storage and counting design to future work. It also resolves inconsistent path names, code lengths and schema widths in the image.

```mermaid
flowchart LR
    D["Current fields: code, long_url, created_at"] --> L["Look up saved destination"]
    E["Additional click information required"] --> A["Count clicks and report their times"]
```

Scope separates current requirements from future features. Version 1 creates and opens links; metadata and analytics are stretch contracts. A sample response showing 142 clicks is illustrative, not a measurement or a value derivable from creation time. Click collection requires additional state and defined counting behavior.

## Reproduce the verification

Run from the repository root in **PowerShell**:

```powershell
Set-Location 'D:\.dev\.system_design_poridhi'
powershell -NoProfile -ExecutionPolicy Bypass -File '.\.LAB\3. Whiteboard to Spec\verify.ps1'
```

Expected result: individual PASS lines followed by `Structural verification passed.` and exit code 0. The checker reads only this lab's Markdown; it does not start a service, install packages, edit files or access the network. The execution-policy setting applies only to this new process, without changing the saved machine policy. If organizational policy prevents script execution, use the manual checklist below.

Manual review:

1. Read the Components section, close it, and redraw client, load balancer, app and database. Name each responsibility.
2. Follow Write flow and Read flow against the example above.
3. Check requests and responses for the two core and two future routes, including failure statuses.
4. Check `VARCHAR(32)`, `TEXT`, `TIMESTAMP`, primary key and required fields.
5. Review exclusions and source corrections; ensure future analytics is not treated as implemented.
6. Use AC01–AC11 as later runtime acceptance scenarios, not evidence that a service currently passes them.

## Failures, security and troubleshooting

An alias conflict must preserve the existing mapping and return 409. A missing code returns 404. A database outage is different: return 503 because absence cannot be established. Repeating an anonymous POST can create another link; there is no idempotency guarantee. Even with stateless servers, a lost response after commit creates an uncertain outcome for the caller.

### Validate before saving

Input validation checks whether the supplied data is acceptable. A request containing only `{"custom_alias":"sale"}` has no destination and must return 400 Bad Request without inserting a row (AC03).

```mermaid
flowchart TD
    R["Creation request"] --> V{"Is input valid?"}
    V -->|Yes| S["Attempt to save mapping"]
    V -->|No| E["400 Bad Request; save nothing"]
```

400 asks the caller to correct input. 503 means the service cannot currently complete the operation, even if the input is valid.

### Missing record and failed lookup are different

```mermaid
flowchart TD
    A["Look up my-link"] --> B{"Did the database answer?"}
    B -->|No: unavailable| C["503 Service Unavailable"]
    B -->|Yes| D{"Does the mapping exist?"}
    D -->|No| E["404 Not Found"]
    D -->|Yes| F["302 with saved destination"]
```

A successful lookup with no row supports 404 (AC07). An unavailable database prevents a conclusion about existence, so return 503 (AC09), even for a link that was saved yesterday.

### Uniqueness must survive simultaneous requests

`code` is a primary key: the database must not allow two rows with that same code. Creating an unused custom alias returns 201; trying to create an existing alias returns 409 Conflict and preserves the first mapping.

```mermaid
flowchart TD
    A["Create custom alias my-link"] --> B["Database attempts insert"]
    B --> C{"Code already exists?"}
    C -->|Yes| D["Reject insert; return 409"]
    C -->|No| E["Commit mapping; return 201"]
```

A preliminary “is it available?” check cannot safely enforce this rule. Two requests can overlap, a **race condition**:

```mermaid
sequenceDiagram
    participant A as Request A
    participant D as Database
    participant B as Request B
    A->>D: Is sale available?
    D-->>A: Yes
    B->>D: Is sale available?
    D-->>B: Yes
    A->>D: Insert sale mapped to URL A
    D-->>A: Saved
    B->>D: Insert sale mapped to URL B
    D-->>B: Rejected by unique primary key
```

The database enforces uniqueness at insertion; the app translates the conflict into 409. Under otherwise successful processing, two simultaneous requests for the same unused alias yield one 201, one 409 and one saved mapping (AC04). The preliminary check alone would allow both through if storage permitted duplicates.

### Generated collisions have a different recovery

```mermaid
flowchart TD
    C["Database rejects duplicate code"] --> Q{"Who chose it?"}
    Q -->|User chose alias| U["Return 409 Conflict"]
    Q -->|App generated code| R["Generate another code and retry insert"]
    R --> L["Maximum five total attempts; then 503"]
```

The app cannot silently change a requested `sale` alias to `sale2`. It can replace a random code that the user never specifically chose. Five total insert attempts means four remain after the first collision (AC05). Neither branch overwrites an existing mapping.

### A repeated request is not a code collision

**Idempotency** means repeating an operation does not add duplicate effects. Version 1 offers no idempotency guarantee for creation without an alias:

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as App
    participant D as Database
    B->>A: Create link without custom alias
    A->>D: Save code aB3x9zQ
    D-->>A: Committed
    A--xB: 201 response is lost
    B->>A: Repeat creation request
    A->>D: Save another generated code
```

Two unique codes can point to the same destination, so primary-key uniqueness does not prevent duplicate effects. Retrying after a committed creation with the same custom alias instead produces 409, leaving the original record intact. A lost response does not tell the browser whether the save committed (AC10).

The public design intentionally excludes authentication and abuse detection. Consequently, it is not ready for unrestricted public operation without further decisions. Validate input, parameterize SQL, avoid logging full destination URLs with sensitive query values, and do not mistake an unguessable-looking code for access control. No credentials are stored in this lab.

If diagrams appear as code, use a Mermaid-capable viewer or the prose walkthrough. If the source link is absent in a public checkout, obtain the course image locally; the spec stands on its own. No services or paid resources were created, so there is no runtime cleanup.

## Evidence and learning checks

See [verification.md](verification.md) for actual structural checks and limitations. Mermaid syntax was reviewed for consistency; rendering and runtime performance were not measured. No learner recall claim is made.

### Written rules and observed behavior

```mermaid
flowchart LR
    D["Specification files"] --> S["Structural checks"]
    S --> P["Required details are present"]
    A["Future running application"] --> R["Runtime tests"]
    R --> B["Observe actual responses and saved data"]
```

Finding `409 Conflict` in the document proves only that the text exists. Like checking whether a recipe contains a baking instruction, it does not prove anyone carried it out. An app that overwrites an existing mapping and returns 201 fails the requirement even if its specification says 409.

The successful checker run in `verification.md` is historical evidence from 2026-10-14. No scripts or runtime tests were rerun during lesson consolidation. The README's additional diagrams were reviewed as Markdown/Mermaid text; they were not rendered.

### Trace a requirement to an acceptance check

| Requirement connection | Concrete artifact or behavior |
| --- | --- |
| User need | Opening a saved link reaches its original destination |
| Data | `links.code` identifies the row; `links.long_url` supplies the destination |
| Interface | `GET /:code` in `system.spec.md`, Core API contracts |
| Responsibilities | Load balancer forwards; app looks up and responds; database returns the mapping |
| Acceptance check | AC06: response is 302 with the exact saved Location; browser separately requests it |

```mermaid
flowchart LR
    R["Requirement: open saved link"] --> I["GET /:code"]
    I --> D["Look up saved mapping"]
    D --> O["302 with correct Location"]
    O --> C["Browser requests destination"]
```

A wrong destination fails AC06 despite a 302 status. Checking the status, header and preserved data together makes the requirement observable.

## Independent exercise: library book lookup

This completed design exercise transfers the method to a different domain; it does not add library features to the URL shortener. Assume a librarian registers books with unique codes, and readers look up titles by code.

```mermaid
flowchart LR
    L["Librarian registers a book"] --> S["Book lookup service"]
    R["Reader submits a book code"] --> S
    S --> D[("Stored book records")]
```

### Reviewed design

| Field | Purpose |
| --- | --- |
| `book_code` | Unique identifier and primary key |
| `title` | Required book title |
| `author` | Author name; whether required or optional remains to be specified |
| `created_at` | Registration timestamp; database should supply it |

Create a record with `POST /books`:

```json
{"book_code":"B101","title":"Clean Code","author":"Robert C. Martin"}
```

Return 201 Created only after commit, with the saved book fields. `GET /books/B101` returns 200 OK and the saved record. These are proposed contracts, not executed requests.

| Condition | Response and required effect |
| --- | --- |
| Duplicate book code | 409 Conflict; preserve original record |
| Missing or blank title | 400 Bad Request; insert no row |
| Unknown book code after successful lookup | 404 Not Found |
| Database unavailable | 503 Service Unavailable; no false success |

The client sends requests and displays results. The load balancer routes to healthy app instances. The app validates data, performs create/lookups and maps errors to HTTP responses. The database durably stores records and enforces uniqueness, including concurrent registrations.

### Observable duplicate-registration check

1. Register `B101` with title `Clean Code`; expect 201.
2. Register `B101` with title `Different Title`; expect 409.
3. Look up `B101`; expect 200 with the original title `Clean Code`.

The final lookup verifies preservation, beyond merely observing 409. Use a database unique constraint and insert-only creation; an upsert that replaces the record violates this requirement. An **upsert** is an operation that inserts or updates when a record already exists.

The exercise correctly connected data, interfaces, responsibilities and error outcomes. The refinements are to define author optionality, reject blank titles, use the database creation time and acknowledge creation only after commit. Its checklist contains expected results, not measured results from a running library service.

Try answering before reading the short answers:

- Why is a database needed? Because a later request, possibly handled by another app, needs the saved code-to-URL mapping.
- Why is a preliminary alias lookup insufficient? Two requests can both see “free”; the atomic unique insert determines the winner.
- Which component fetches the destination? The browser after receiving Location.
- Can analytics be built from three columns alone? No; click events or counts need additional state and defined counting behavior.

The transferable skill is turning a vague arrow into a precise input, responsibility, stored state and checkable outcome.
