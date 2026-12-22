# docs/api — the outward API contract

> **What this is.** The interface contract **other projects and external teams integrate against**, written for a
> reader who does not have this repository. It is a permanent deliverable, not scratch (constitution §3b).
> **What it is not.** A copy of the generated OpenAPI/swagger document. The generated spec is produced from code and
> is authoritative for *fields*; this directory is authoritative for *meaning*: auth, errors, side effects,
> transaction boundaries, retries, concurrency, framework behaviour. **Duplicating the spec here is a defect.**
> **Gate.** `node src/scripts/check-api-docs.mjs` — fails on an undocumented route, a missing index row or a missing
> change-log entry. It is wired into `turn-close.mjs`, so it runs at every wrap-up; run it directly after any contract
> change.

## 1. Read in this order

1. [`conventions.md`](conventions.md) — everything cross-cutting: base URL, auth, versioning, error envelope and code
   registry, pagination, idempotency, rate limits, time formats, tracing, async delivery.
2. [`endpoints/README.md`](endpoints/README.md) — the endpoint index; jump to the resource you need.
3. [`CHANGELOG.md`](CHANGELOG.md) — what changed, when, and whether it breaks you.

## 2. Endpoint index

| Resource | File | Endpoints | Status |
| --- | --- | --- | --- |
| <resource> | `endpoints/<resource>.md` | `GET /api/v1/…` | draft |

> Every file in `endpoints/` (except `README.md` and `_template.md`) needs a row here **and** must appear in
> `endpoints/README.md`. `check-api-docs.mjs` fails otherwise. `Status` = `draft` / `verified` / `stale`.

## 3. What every endpoint document must state

A route described only by its path and fields is a failed document. Each entry covers:

1. Purpose and boundary — what it does, what it does **not** do, which bounded context owns it.
2. Permissions and preconditions — role/scope, tenant isolation, required resource state.
3. Request — path/query/header/body, constraints, **validation order**, defaults, units and precision.
4. Response — a realistic (sanitized) example, field semantics, nullability, where pagination lives.
5. Errors — `HTTP status + business code + trigger + what the client should do`, referencing the envelope in
   `conventions.md` instead of restating it.
6. Side effects — transaction boundary, domain events/messages emitted, cache writes and TTL, downstream calls and
   their failure semantics.
7. Concurrency and retry — safe to retry? idempotency key? optimistic lock / version field? conflict code?
8. Framework behaviour invisible from outside — interceptors/filters, serialization and time format, how the global
   exception handler maps failures, timeouts and rate limits, when async work or callbacks happen, where auth is
   actually enforced.
9. A paste-ready `curl` example including the required headers.
10. `status` (`draft`/`verified`/`stale`) and `last verified against` (commit id or spec timestamp).

Items 6–8 are the reason this directory exists. Without them, this is just a second copy of swagger.

## 4. How the inventory is compared

`check-api-docs.mjs` extracts the routes this directory documents (a route written as `` `GET /api/v1/orders` `` in
backticks anywhere under `docs/api/`) and compares them with an inventory:

| Inventory source | How |
| --- | --- |
| `docs/api/openapi.json` (default, if present) | generated spec; the script walks its `paths` object |
| `--inventory <file>` | any other OpenAPI JSON, or a plain-text file with one `METHOD /path` per line |

Undocumented (inventory ∖ docs) → **FAIL**. Documented but absent from inventory → **WARN** (stale entry).
No inventory → **WARN**: the structure is still checked, drift is not.

Produce the inventory once, never by hand if the stack can generate it:

```bash
# Spring Boot + springdoc (base URL and path per the project's own configuration)
curl -s http://localhost:8080/v3/api-docs -o docs/api/openapi.json
# anything else: a plain list is enough
printf 'GET /api/v1/orders\nPOST /api/v1/orders\n' > docs/api/.routes.txt
```

## 5. Change discipline

- **Same turn as the contract change.** Endpoint, field, error code, auth, pagination or serialization moves →
  `docs/api/` and `CHANGELOG.md` move in the same change (constitution §3b). "Document it later" is not a plan.
- **Breaking change ⇒ version or deprecation window** + a `CHANGELOG.md` entry + the migration action for consumers.
- **Every path named here must exist** (constitution §8.5). Unverified statements are labelled **Assumed** or
  **Not verified**, never written as fact.
- **No real credentials** — tokens, keys and passwords in examples are placeholders (constitution §9.4).
