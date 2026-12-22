---
name: database
description: 数据库工程规范：表设计、版本化迁移与回滚、查询与性能、事务与并发、数据安全。涉及表结构/SQL/迁移/事务/数据修复时加载。
---

# Database Engineering Specification

> Key words MUST / MUST NOT / SHOULD / MAY follow RFC 2119. Destructive or structural changes are **⚠️ DECISION
> GATE** operations.

## 1. Design

1.1 Define entity relationships, business constraints, data lifecycle, and query scenarios before defining table
structure.

1.2 Fields MUST declare type, length, nullability, default value, and business meaning.

1.3 MUST evaluate primary keys, unique constraints, necessary indexes, and index redundancy.

1.4 Design indexes from actual query conditions, sorting, paging, and data volume; MUST NOT mechanically index every
field.

## 2. Migration and Change

2.1 All schema changes MUST have versioned migration scripts with a change history.

2.2 **⚠️ DECISION GATE:** before any schema migration, present the migration plan (forward + rollback) and its impact
for developer approval.

2.3 Schema changes MUST consider backward compatibility, rollback, and migration cost.

2.4 MUST NOT run DROP, TRUNCATE, bulk DELETE, or irreversible data fixes without authorization.

## 3. Query and Performance

3.1 MUST use parameter binding; control dynamic table/field names and sort expressions via a whitelist.

3.2 List queries MUST consider paging, sort stability, and performance at scale.

3.3 MUST NOT perform unnecessary per-row DB queries/updates inside loops.

3.4 Base SQL performance optimization on execution plans and evidence, not guesses.

## 4. Transactions and Concurrency

4.1 Keep transaction boundaries clear; avoid long transactions and needless lock contention.

4.2 For critical state updates, MUST use optimistic locking, unique constraints, or other concurrency protection.

4.3 For money, inventory, balances, and counters, MUST define precision, consistency, and concurrency strategy
explicitly.

## 5. Data Safety

5.1 MUST isolate test data from production; never copy real sensitive data into dev/test environments.
