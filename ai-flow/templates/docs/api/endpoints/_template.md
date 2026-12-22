---
id: API-resource
type: fact
title: 资源接口说明
status: draft
references: src/routes/resource
source: docs/api/openapi.json
verified_at: YYYY-MM-DD
pair: .ai/api/endpoints/resource.md
---

# <resource> — API

- **status**: draft <!-- draft | verified | stale -->
- **owner**: <team or person>
- **bounded context**: <name>
- **last verified against**: <commit id / OpenAPI timestamp> <!-- never "latest" -->

## 1. Purpose and boundary

<What this resource is for, in one paragraph. What this document deliberately does **not** cover, and where that
lives instead. How it relates to the rest of the system.>

## 2. Endpoints

### `GET /api/v1/<resource>/{id}` — <one-line job>

- **Purpose**: <…>
- **Permissions / preconditions**: <role or scope> · <tenant isolation rule> · <required state of the resource>
- **Path params**: `<id>` — <type, constraints>
- **Query params**: `<name>` — <type, default, allowed range> · unknown params: <rejected | ignored>
- **Headers**: `<Authorization: Bearer …>` · `<Idempotency-Key>` (mutations) · `<X-Request-Id>` (recommended)
- **Body**: see the field table — validation order is <order>, the first failure wins

| Field | Type | Required | Constraints | Default | Notes |
| --- | --- | --- | --- | --- | --- |
| `<name>` | `<string>` | `<yes>` | `<max 64, pattern …>` | `<—>` | `<unit, precision, meaning>` |

**Example request**

```bash
curl -s -H 'Authorization: Bearer <TOKEN>' -H 'X-Request-Id: <uuid>' \
  'https://<host>/api/v1/<resource>/<id>'
```

**Example response `200`**

```json
{ "<field>": "<value>", "<nested>": { "…": "…" } }
```

**Errors** (envelope and code registry: `conventions.md` §4)

| Code | HTTP | Trigger | Client action |
| --- | --- | --- | --- |
| `<CODE>` | `<409>` | `<…>` | `<retry / fix input / prompt user / contact support>` |

**Side effects** — transaction boundary `<…>` · emits `<event>` `<when>` · cache `<key, TTL>` · downstream calls
`<…>` and their failure semantics `<…>`.

**Concurrency and retry** — safe to retry: `<yes/no>` · idempotency key: `<required/optional>` · version field
`<…>` · conflict result `<…>`.

**Framework behaviour** — `<interceptor/filter that runs>` · serialization/time format `<…>` · how the global
exception handler maps these failures `<…>` · timeout `<…>` · rate limit `<…>` · async work and when it completes
`<…>` · where auth is actually enforced `<…>`.

## 3. Terminology

| Term | Meaning in this context |
| --- | --- |
| `<term>` | `<…>` |

## 4. Open questions

- `<unknown, owner, what it blocks>` <!-- an open question must not be written up as settled behaviour -->
