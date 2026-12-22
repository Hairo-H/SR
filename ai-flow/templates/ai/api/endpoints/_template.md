---
id: API-resource
type: fact
title: Resource API contract
status: draft
references: src/routes/resource
source: docs/api/openapi.json
verified_at: YYYY-MM-DD
pair: docs/api/endpoints/resource.md
---

AI-READ: AI 专读的端点语义摘要。先核对 source 与代码；本文件仅用于任务执行和检索，给人展示 pair。字段列表以生成的 OpenAPI 为准；这里记录仅从 schema 看不出的语义。

endpoints: METHOD /path
auth: 待填写
preconditions: 待填写
errors: code => trigger => client_action
side_effects: 待填写
transaction: 待填写
idempotency: 待填写
retry: 待填写
concurrency: 待填写
async_delivery: 待填写
framework_behavior: 待填写
unknowns: 待填写
