---
name: ddd-architecture
description: DDD 与分层架构规范：限界上下文、聚合/实体/值对象、四层职责与依赖方向、事务与一致性、模块边界、架构验证。架构设计/领域建模/跨层访问/模块划分时加载。
---

# DDD Architecture Specification

> Key words MUST / MUST NOT / SHOULD / MAY follow RFC 2119. Architecture changes are **⚠️ DECISION GATE** operations.

## 1. Architecture Goals

1.1 Organize code by business domain and rules, not by piling all business into Controller/Service/Mapper technical
types.

1.2 Prefer DDD strategic and tactical design for complex business.

1.3 Define responsibilities for bounded context, aggregate, entity, value object, domain service, application
service, repository, and domain event.

1.4 Keep domain rules independent of web frameworks, DB implementations, and external infrastructure.

1.5 **⚠️ DECISION GATE:** choose layered monolith, modular monolith, or microservices by business complexity and
present the choice to the developer; DDD does not imply microservices.

## 2. Recommended Layers

**Interface / Presentation** — receives HTTP/RPC/message requests; handles protocol conversion, format validation,
and response assembly; calls application use cases. No core business decisions. No direct access to DB mappers or
repository implementations.

**Application** — orchestrates use cases and transaction boundaries; calls domain objects; coordinates aggregates,
repositories, domain services, and external ports; handles use-case-level permissions, idempotency, and flow control.
MUST NOT become a giant Service holding all business rules.

**Domain** — defines entities, value objects, aggregate roots, domain services, domain events, and repository
interfaces; holds business invariants, state transitions, and core rules. No direct dependency on Spring MVC, ORM
entities, DB mappers, or concrete remote clients. Aggregates MUST enforce their own invariants. Domain objects MUST
NOT be anemic data containers with only getters/setters.

**Infrastructure** — implements repository interfaces; implements DB access, messaging, caching, file storage, and
third-party calls; maps domain objects to persistence objects. MUST NOT expose DB models as domain models.

## 3. Dependency Rules

- Interface → Application.
- Application → domain business capabilities and abstractions.
- Domain MUST NOT depend on infrastructure implementations.
- Infrastructure MAY depend on domain interfaces and provide implementations.
- Wire abstractions and implementations via DI or explicit assembly.
- MUST NOT create circular dependencies or bypass architecture boundaries via static globals.
- Cross-context interaction via public interfaces, application services, domain events, or an explicit
  anti-corruption layer.

## 4. Aggregates and Domain Model

4.1 Define aggregates around business invariants, not database tables.

4.2 Aggregate roots MUST maintain the consistency of their internal state.

4.3 External contexts SHOULD operate aggregates through root behavior, not mutate internal objects freely.

4.4 Value objects MUST define equality by business semantics; prefer immutability.

4.5 Domain services hold only behavior that belongs to no single entity/value object.

4.6 Application services organize use cases; MUST NOT replace entity/value-object/domain responsibilities.

4.7 Design repository interfaces from domain and persistence needs; avoid exposing generic CRUD that erodes business
boundaries.

4.8 MUST NOT mechanically turn every table into an aggregate root.

4.9 MUST NOT put all validation in Controller/Application Service; the domain model MUST guarantee aggregate
invariants itself.

## 5. Transactions and Consistency

5.1 Application layer owns local transaction boundaries; the domain layer MUST NOT control DB transactions directly.

5.2 Strong consistency within one aggregate in a clear transaction boundary.

5.3 Cross-aggregate/cross-service operations MUST state their consistency strategy; do not assume a natural global
transaction.

5.4 Domain events MUST define trigger timing, content, and failure handling.

5.5 Choose transactional messaging, Outbox, idempotent consumption, or Saga based on actual needs — MUST NOT
introduce all of them for formality.

5.6 Async event consumption MUST handle duplicate delivery, ordering, retries, and dead letters.

5.7 State changes MUST consider concurrency races, optimistic locking, or other concurrency control.

## 6. Module Boundaries

6.1 Organize top-level modules by bounded context.

6.2 Modules MUST expose clear public interfaces; no direct access to other modules' internals.

6.3 Shared modules hold only stable, cross-module reusable capability.

6.4 MUST NOT create common/utils/manager catch-all modules.

6.5 Prefer explicit conversion or anti-corruption layers for cross-context model conversion and external-system
adaptation.

## 7. Architecture Verification

7.1 New modules MUST state responsibility, dependency direction, and bounded context.

7.2 Important modules MUST have an architecture or dependency diagram.

7.3 Use ArchUnit where needed to verify forbidden dependencies, layering, and circular dependencies.

7.4 **⚠️ DECISION GATE:** architecture changes MUST present benefit, cost, migration risk, and test plan for
developer approval.

7.5 Simple CRUD MAY simplify the domain layer, but MUST NOT scatter business logic arbitrarily.
