# API conventions — cross-cutting protocol

> Everything here applies to **every** endpoint; an endpoint document refers to it instead of restating it.
> Fill each section during bootstrap (`/ai-init`) or at the first contract change, then keep it current: a stale
> convention misleads every consumer at once. Unverified values are marked **Assumed** / **Not verified** (§8.2).

## 1. Base URL and environments

| Environment | Base URL | Notes |
| --- | --- | --- |
| local | `<http://localhost:8080>` | |
| staging | `<https://…>` | |
| production | `<https://…>` | |

- API prefix / version in path: `<e.g. /api/v1>` · Content type: `<application/json; charset=utf-8>`.
- TLS, HSTS, CORS policy: `<…>`.

## 2. Authentication and authorization

- Scheme: `<Bearer JWT | OAuth2 client credentials | API key header | session cookie>`.
- Obtaining a token: `<endpoint / flow>` · Carried as: `<Authorization: Bearer <token>>`.
- Lifetime: `<access TTL>` · Refresh: `<endpoint / behaviour>` · Revocation: `<…>`.
- Where it is enforced: `<gateway | filter/interceptor | controller annotation>` — say which, because "401 vs 403"
  differences come from here.
- Tenant / ownership isolation: `<how a caller is confined to its own data>`.
- Roles and scopes: `<list, or a pointer to the authoritative table>`.

## 3. Versioning, compatibility, deprecation

- Versioning strategy: `<path | header | media type>`; current version `<v1>`.
- Compatibility promise: `<additive changes only within a version | …>`.
- Deprecation: `<announcement channel>`, `<minimum window>`, `<sunset header used?>`.

## 4. Error envelope and code registry

```json
{
  "code": "<STABLE_BUSINESS_CODE>",
  "message": "<human readable, may be localized>",
  "requestId": "<correlation id, echo of the request header>",
  "details": [{ "field": "<name>", "reason": "<constraint violated>" }]
}
```

- HTTP status ↔ code mapping: `<400 validation | 401 unauthenticated | 403 forbidden | 404 absent | 409 conflict/state | 422 semantic | 429 throttle | 5xx server>`.
- **Code registry** — append-only; a code is never reused for a different meaning:

| Code | HTTP | Meaning | Client action |
| --- | --- | --- | --- |
| `<CODE>` | `<404>` | `<…>` | `<retry / fix input / prompt user / contact support>` |

- Messages are for humans and may change; **`code` is the contract**.

## 5. Pagination, filtering, sorting

- Pagination: `<page/size | cursor>`; default `<…>`, maximum `<…>` (exceeding it: `<clamped | error>`).
- Response envelope for lists: `<{ items, page, size, total } | { items, nextCursor }>`.
- Filtering: `<parameter naming, allowed fields, operators>` · Sorting: `<field,direction[,fields]>`, allow-list? `<…>`.
- Stability: `<sort tie-breaker so pages do not skip/duplicate>`.

## 6. Idempotency and concurrency

- Idempotency header: `<Idempotency-Key>`, scope `<per caller + route>`, retention `<…>`; replay returns `<…>`.
- Optimistic locking: `<version field / If-Match ETag>`; conflict code `<409 + CODE>`.
- Duplicate submission semantics: `<…>`.

## 7. Rate limits and retries

- Limits: `<per key / per IP / per tenant>`, `<n> req per <window>`, headers `<RateLimit-*, Retry-After>`.
- Client retry advice: `<which codes are retryable, backoff (jittered exponential), max attempts>`.
- Server timeouts and what a timeout means for a mutating call: `<…>`.

## 8. Time, timezone, character set

- Timestamps: `<ISO-8601 with offset | epoch millis UTC>`, field suffix convention `<…>`.
- Dates without time: `<format>`; business timezone: `<…>`.
- Character set: `UTF-8`; number/amount format: `<scale, currency handling>`; booleans/enums: `<…>`.

## 9. Tracing and observability

- Caller SHOULD send: `<X-Request-Id / traceparent>`; server echoes it in `<header>` and in the error envelope.
- What to quote when reporting a problem: `<requestId + timestamp + endpoint>`.

## 10. Transport and payload rules

- Max body size `<…>`, multipart upload `<field names, size limit, accepted types>`, compression `<…>`.
- Null vs absent semantics: `<…>`; unknown-field policy: `<rejected | ignored>`.
- Bulk operations: `<limits, partial-success semantics, per-item results>`.

## 11. Asynchronous work, events, callbacks

- Long-running calls return `<202 + job id>`; polling `<endpoint>`, or callback `<delivery semantics: at-least-once?>`.
- Event/message names, payload versioning and ordering guarantees: `<…>`.
- What a consumer must tolerate (duplicates, out-of-order, redelivery): `<…>`.

## 12. Open questions

- `<unknown that blocks a consumer — owner, by when>`
