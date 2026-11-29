# URL Shortener: Requirements

## Problem
Design a URL shortener like bit.ly: users submit a long URL, receive a short code, and visit that code to reach the original URL.

## Assumptions and contract
Proposed v1 decisions; targets below are not measured results. Base URL: `https://s.example`.
JSON `POST /shorten` accepts `url` and optional `alias`; success is `201` with `code` and `short_url`.
Accept absolute HTTP/HTTPS URLs up to 2,048 characters; reject invalid input with `400`.
Generated codes use seven case-sensitive letters/digits; retry collisions without overwriting mappings.
Aliases use 1–32 case-sensitive letters/digits/hyphens; reserve `shorten`, `analytics`, and `health`.
`GET /:code` returns `302` with the exact stored URL in `Location` and `Cache-Control: no-store`.
Mappings persist until an agreed deletion policy; repeated URLs may receive different codes.
`GET /analytics/:code` exposes only an aggregate click count; unknown codes return `404`.
Persist click timestamp and user-agent; assume 30-day event retention and eventual analytics updates.

## Functional Requirements
| ID | Requirement | Acceptance check |
| --- | --- | --- |
| FR-1 | The system shall return a seven-character code for a valid URL without an alias. | POST a valid URL; expect 201, seven letters/digits, and a usable short_url. |
| FR-2 | The system shall redirect a known code to its original URL. | GET the code without following redirects; expect 302 and exact Location. |
| FR-3 | The system shall return 404 Not Found for an unknown code. | GET an unused code; expect 404 and no Location. |
| FR-4 | Users can provide an optional custom alias. | POST an available valid alias; expect 201 and that alias in code; verify redirect. |
| FR-5 | The system shall reject duplicate custom aliases. | Submit the same alias twice; expect 409 Conflict on the second and unchanged mapping. |
| FR-6 | The system shall record timestamp and user-agent for every successful redirect. | Redirect once; inspect event fields and verify the aggregate count increases within one second. |

## Scope
| Feature | Status | Reason |
| --- | --- | --- |
| URL shortening and redirects | In | Delivers the core user journey, including input and missing-code errors. |
| Custom aliases | In | Makes short links memorable, with duplicate protection. |
| Basic click analytics | In | Shows usage without a reporting dashboard. |
| Accounts and login | Out (v1) | Core flow can operate anonymously. |
| Custom domains | Out (v1) | Adds domain and certificate management. |
| Link expiry and QR-code generation | Out (v1) | Adds lifecycle or presentation work beyond the core journey. |
| Full spam/abuse classifier | Out (v1) | Needs a separately agreed abuse policy and detection project. |
| Bulk CSV import | Stretch | Repeated API calls suffice until the core is complete. |

## Non-Functional Requirements
Exactly three prioritized drivers; all loads and targets are planning assumptions.
| ID / driver | Metric | Target | Load condition | Measurement method |
| --- | --- | --- | --- | --- |
| NFR-1 / Redirect latency | Server request-to-response duration on known-code GET | p99 < 100 ms | 10,000 redirects/s sustained for 30 min; representative hot/cold codes | Endpoint histogram; load-test p99 including failures; alert on p99 > 100 ms for 5 min. |
| NFR-2 / Availability | Fraction of scheduled known-code probes returning correct 302 | >= 99.9% per 30-day month | Same 10,000 redirects/s | Probe every 30 s from three regions; count timeouts, errors, and wrong Location as failures. |
| NFR-3 / Mapping durability | Annual fraction of acknowledged mappings retained intact | >= 99.999999999% | 100 mapping writes/s sustained | Review storage durability design; quarterly backup restore with record counts and checksums; track any lost acknowledged mappings. |

## Open Questions
- Should codes be case-insensitive? Interim decision: case-sensitive.
- Is the 2,048-character URL limit sufficient? Interim decision: validate absolute HTTP/HTTPS syntax.
- Is permanent 301 redirect behavior desired? Interim decision: 302 with explicit no-store.
- How long should click events remain? Interim decision: 30 days, aggregate counts persist.
- What per-IP (Internet Protocol address) or global rate limits are needed? Production policy remains open.
- On deletion, return 410 Gone or keep working? Interim decision: no user deletion in v1.

## Review boundary
This is a buildable lab contract, not production approval: abuse controls and event access need review before public release.
The durability target follows the image; a restore drill checks recovery, not statistical proof of eleven nines.
