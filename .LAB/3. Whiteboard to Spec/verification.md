# Verification record

## Scope

This lab produces a design specification, not a running URL shortener. Review uses the selected image and [system.spec.md](system.spec.md); structural checks use [verify.ps1](verify.ps1). Runtime AC01–AC11 remain requirements for a future implementation.

## Source checklist review

| Source check | Evidence | Review outcome |
| --- | --- | --- |
| Four boxes can be reconstructed | Components diagram and responsibility paragraphs | All four present; human recall not measured. |
| Four APIs with request and response | Core API contracts and Stretch APIs | Two core contracts complete; future examples and their assumptions explicit. |
| Typed database schema | Data model table, SQL and ER diagram | Three columns; alias-capable VARCHAR(32); DB timestamp default. |
| Creation and redirect data flows | Write flow and Read flow sequences | Both paths include component interactions and failures. |
| Explicit out-of-scope boundary | Out of scope | All visible exclusions represented, including A/B testing. |
| Redirect status stated | GET /:code | 302 Found and Location specified. |

## Executed verification

On 2026-10-14, the direct script invocation was blocked by PowerShell execution policy. Then ran `powershell -NoProfile -ExecutionPolicy Bypass -File '.\.LAB\3. Whiteboard to Spec\verify.ps1'` from the repository root; this changes policy only for that process. Result: all structural assertions passed, exit code 0. Checks cover required routes, components, schema terms, statuses, four spec diagrams, eleven acceptance scenarios, one H1 per Markdown, paired fences and existing relative link targets. The source link exists locally; ignored course images are not guaranteed in a public clone.

Manual review checked diagram/prose consistency, creation acknowledgement after commit, database uniqueness under alias races, separation of missing records from storage errors, custom-alias redirect support, source discrepancies, retry semantics and stretch-data limitations. This review is evidence of specification completeness, not performance, resilience or API execution.

## Limits and open implementation decisions

Mermaid rendering was not executed; fences and diagram syntax were inspected. No HTTP service, SQL server, deployment, concurrency experiment or crash experiment ran. The SQL is illustrative, with dialect, case-sensitive comparison and UTC configuration left to implementation. Capacity, latency, availability, backup/recovery and deployment targets are not supplied by the source and have not been invented. Metadata/analytics need future storage and access-policy decisions.

The source's redirect caching explanation was checked against [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4) and [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.5); the spec uses explicit no-store rather than assuming 302 alone prevents caching.
