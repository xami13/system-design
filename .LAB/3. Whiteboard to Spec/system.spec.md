# URL Shortener — system specification

Source: [3. Whiteboard to Spec.png](../src/3.%20Whiteboard%20to%20Spec.png). This is a design contract for later implementation; no service is deployed by this lab.

## Goal and boundary

Anyone with a browser can submit a long Uniform Resource Locator (URL), receive a short link, and open that link to reach the original destination. Version 1 has anonymous creation and redirect, optional custom aliases, one shared SQL database, and no deletion.

## Components

```mermaid
flowchart LR
    C["Client: browser or phone"] -->|HTTPS request| L["Load balancer: TLS and routing"]
    L -->|Forward HTTP request| A["App server: stateless logic"]
    A -->|Insert or select mapping| D[("SQL database: links")]
    D -->|Committed row or lookup result| A
    A -->|Status, headers, body| L
    L -->|HTTPS response| C
```

The client submits and follows links. The load balancer terminates Transport Layer Security (TLS), the encryption used by HTTPS, and forwards to one app server in v1; later it can select among healthy servers. The app validates inputs, chooses codes, saves mappings, and returns redirects. The database owns durable link state. Internal HTTP assumes a trusted private network; encrypt internal traffic if that assumption does not hold.

Stateless means an app server needs no request-specific business state retained locally between calls. It may hold temporary variables or connection pools. Any server using the same database can answer the next request; this does not guarantee that a crashed request completed.

## Core API contracts

Application Programming Interface (API) contracts define the request and observable response. HTTP is Hypertext Transfer Protocol; JSON is JavaScript Object Notation. JSON bodies use `Content-Type: application/json`. All examples are illustrative, with public origin `https://shortener.example` supplied by trusted configuration, not a client Host header.

### POST /api/shorten

Public, no authentication. Request:

```json
{"long_url":"https://example.com/very/long/path","custom_alias":"my-link"}
```

`long_url` is required; `custom_alias` is optional. Without an alias, generate exactly seven random base62 characters (`A-Z`, `a-z`, `0-9`). With an alias, use that alias as `code`. Return only after the insert commits:

```http
HTTP/1.1 201 Created
Content-Type: application/json

{"short_url":"https://shortener.example/my-link","code":"my-link","long_url":"https://example.com/very/long/path","created_at":"2026-08-16T10:30:00Z"}
```

Without an alias, the same response shape has, for example, `code: "aB3x9zQ"` and `short_url: "https://shortener.example/aB3x9zQ"`.

| Condition | Status | JSON body |
| --- | --- | --- |
| Missing long URL | 400 Bad Request | `{"error":"long_url is required"}` |
| Invalid URL, JSON or alias | 400 Bad Request | `{"error":"invalid input"}` |
| Requested alias already exists | 409 Conflict | `{"error":"alias 'my-link' is already taken"}` |
| Storage unavailable or generation retry limit exhausted | 503 Service Unavailable | `{"error":"service temporarily unavailable"}` |

The 503 and precise validation policy are added design decisions: accept only absolute HTTP/HTTPS URLs with a host and no embedded credentials or control characters; preserve the validated destination, including query and fragment. Reject malformed JSON and non-string fields. Aliases must match `[A-Za-z0-9_-]{1,32}`, are case-sensitive, and cannot be `api` (reserved route). A supplied empty or null alias is invalid, not omitted. Do not fetch the destination during validation.

Use a unique database insert as the authority, not a check-then-insert alone. On a generated-code conflict choose another code, with at most five insert attempts before 503. On a custom-alias conflict return 409 without overwriting the existing row. Randomness is not an authorization mechanism.

### GET /:code

Public, no request body. `:code` is a path placeholder: `GET /aB3x9zQ` looks up that code. Custom aliases such as `my-link` work through the same route, even though generated codes are seven characters.

```http
HTTP/1.1 302 Found
Location: https://example.com/very/long/path
Cache-Control: no-store
```

No JSON success body is required. The browser makes a separate request to the destination; the shortener does not proxy its content. Unknown codes return `404 Not Found` with `{"error":"link not found"}`. Database failures return the 503 above, never a misleading 404. `Cache-Control: no-store` is an added policy to avoid storing redirect responses.

## Data model

One table, `links`, stores the mapping. A primary key uniquely identifies a row and supports lookup by code. A custom alias lives in `code`, not another column.

| Column | SQL type | Constraint / responsibility |
| --- | --- | --- |
| code | VARCHAR(32) | PRIMARY KEY; case-sensitive comparison |
| long_url | TEXT | NOT NULL; validated destination |
| created_at | TIMESTAMP | NOT NULL; database-generated creation time, UTC convention |

An illustrative SQL definition (database dialect and UTC configuration must be selected before implementation):

```sql
CREATE TABLE links (
    code VARCHAR(32) PRIMARY KEY,
    long_url TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Bind values as parameters; do not concatenate user input into SQL.
-- INSERT INTO links (code, long_url) VALUES (:code, :long_url);
-- SELECT long_url FROM links WHERE code = :code;
```

The SQL alone does not enforce case sensitivity or URL validation on every database. Configure a case-sensitive code collation/comparison and UTC timestamp handling in the eventual implementation. Return timestamps in UTC with `Z`. Example row: `aB3x9zQ`, `https://example.com/very/long/path`, `2026-08-16 10:30:00`.

```mermaid
erDiagram
    LINKS {
        varchar32 code PK
        text long_url
        timestamp created_at
    }
```

There are no joins: creation inserts one row; redirect selects by its primary key. Durability means acknowledged mappings survive ordinary app and database restarts when backed by correctly configured persistent storage; backups and recovery remain deployment work.

## Write flow

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Load balancer
    participant A as App server
    participant D as Database
    C->>L: POST /api/shorten with long_url and optional alias
    L->>A: Forward request
    A->>A: Validate and select code
    alt Invalid input
        A-->>L: 400 JSON error
        L-->>C: 400 JSON error
    else Valid input
        A->>D: Atomic INSERT code and long_url
        alt Insert committed
            D-->>A: Stored row and created_at
            A-->>L: 201 link record
            L-->>C: 201 link record
        else Custom alias conflict
            D-->>A: Unique constraint conflict
            A-->>L: 409 alias taken
            L-->>C: 409 alias taken
        else Generated code conflict
            D-->>A: Unique constraint conflict
            A->>A: Regenerate and retry insert, maximum five attempts
            Note over A,D: Return 201 after commit or 503 after exhaustion
        else Storage failure
            D-->>A: Failure
            A-->>L: 503 unavailable
            L-->>C: 503 unavailable
        end
    end
```

The app builds the short URL from the configured public origin and saved code. The client can display or copy it. A successful response must never announce an uncommitted link.

## Read flow

```mermaid
sequenceDiagram
    participant C as Browser
    participant L as Load balancer
    participant A as App server
    participant D as Database
    participant O as Original website
    C->>L: GET /aB3x9zQ
    L->>A: Forward request
    A->>D: SELECT long_url by code
    alt Found
        D-->>A: Saved destination
        A-->>L: 302 with Location and no-store
        L-->>C: 302 with Location and no-store
        C->>O: Separate request to destination
        O-->>C: Destination response
    else Missing
        D-->>A: No row
        A-->>L: 404 link not found
        L-->>C: 404 link not found
    else Database failure
        D-->>A: Failure
        A-->>L: 503 unavailable
        L-->>C: 503 unavailable
    end
```

The shortener controls its lookup and response; it cannot guarantee that the external website is available.

## Stretch APIs — future contracts

Listed to satisfy the source checklist; neither is a v1 feature. These response details are proposed where the image leaves them open.

| Request (no body) | Proposed success | Missing code |
| --- | --- | --- |
| GET /api/links/:code | 200 JSON metadata below | 404 `{"error":"link not found"}` |
| GET /api/links/:code/analytics | 200 JSON counts and timestamps below | 404 `{"error":"link not found"}` |

Metadata example:

```json
{"code":"aB3x9zQ","short_url":"https://shortener.example/aB3x9zQ","long_url":"https://example.com/very/long/path","created_at":"2026-08-16T10:30:00Z","clicks":142}
```

Analytics example (illustrative count of two, separate from the metadata example):

```json
{"code":"aB3x9zQ","clicks":2,"timestamps":["2026-08-16T10:31:00Z","2026-08-16T10:32:00Z"]}
```

The three-column table cannot produce clicks or event timestamps. Later work must define event storage, counting semantics (requests versus humans), retention, pagination and privacy. Do not invent zero counts for unavailable analytics. Authentication and access policy for these future APIs remain undecided.

## Decisions and tradeoffs

| Decision | Reason and limit |
| --- | --- |
| Seven random base62 characters | `62^7 = 3,521,614,606,208` possibilities; collisions remain possible, hence unique insert and retry. Codes are public identifiers, not secrets. |
| Stateless app | Easier horizontal scaling (adding servers); shared database and load balancer can still fail. No sticky sessions, where a client must return to the same server, are needed. |
| One SQL table | Simple durable mapping and indexed lookup; no measured capacity or availability guarantee is claimed. |
| Separate load balancer | Stable public address and later server distribution; v1 can forward to one app. |
| 302 redirect | Temporary redirect suitable for this contract; explicit cache policy handles storage, rather than assuming status alone guarantees a server visit. |
| Optional custom aliases | Convenient readable links; uniqueness conflicts produce 409. |
| Database timestamp | Creation time does not trust a client-supplied clock; DB clock/configuration still require care. |
| No delete or authentication | Keeps the core design small; not a production abuse-control plan. |

## Retry and failure boundaries

There is no v1 idempotency contract (idempotency means retries do not add duplicate effects). Repeating a POST without an alias can create two mappings. Repeating with the same alias returns 409 after a committed creation, even if the first response was lost. A crash before commit may leave nothing; a crash after commit may leave a link without a client acknowledgement. A second app server can serve committed data, but cannot infer the outcome of every interrupted write. Do not silently retry POSTs at the load balancer.

## Out of scope

User accounts/login, custom short-link domains, expiry/automatic deletion, QR codes, password-protected links, spam/abuse detection/CAPTCHA, A/B testing destinations, link deletion, metadata and analytics implementation. CAPTCHA is a challenge intended to distinguish people from automated programs; A/B testing compares alternative destinations. There is no target-update API in v1. No cache, queue, replication topology or paid infrastructure is required here.

## Acceptance checks for a later implementation

| ID | Trigger | Observable expected result |
| --- | --- | --- |
| AC01 | Create valid URL without alias | 201; seven base62 characters; saved URL and DB time match response. |
| AC02 | Create with `my-link` | 201; row code and short URL use `my-link`. |
| AC03 | Missing or invalid input | 400; no row inserted. |
| AC04 | Two simultaneous creations with same alias | Exactly one 201 and one 409; original mapping preserved. |
| AC05 | Force a generated-code collision | Regenerate and insert a new code; no overwrite; five failed attempts yield 503. |
| AC06 | GET an existing generated code or custom alias | 302; exact saved Location; no-store; browser separately requests destination. |
| AC07 | GET unknown code | 404 JSON; no redirect. |
| AC08 | Restart app; route to another app with same DB | Previously committed mapping still resolves; no local link state needed. |
| AC09 | Stop database | 503; no fabricated 201 or 404. |
| AC10 | Repeat POST without alias / with same alias | New mapping may be created / 409 after prior commit; no claim of automatic deduplication. |
| AC11 | Create, restart persistently configured database, then GET | Committed mapping still resolves. |

These are specified checks, not executed runtime tests. Structural lab verification is recorded in [verification.md](verification.md).

## Source inconsistencies resolved

The image sometimes uses `/shorten`; the detailed contract and overview use `/api/shorten`, which is canonical here. Some examples show six-character codes even though the rule says seven; generated examples here use `aB3x9zQ`. The schema diagram shows VARCHAR(7), but the text and summary require VARCHAR(32) to accommodate aliases; this spec uses 32. Redirect accepts aliases as well as generated codes. The source's claim that stateless means no memory is narrowed to no retained local business state. Its claim that 301 caches forever and prevents future changes is too absolute: 301 means permanent movement, 302 temporary movement, and caching depends on policy. See [RFC 9110, redirects](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4) and [RFC 9111, no-store](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.5).
