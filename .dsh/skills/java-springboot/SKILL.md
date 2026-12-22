---
name: java-springboot
description: Java/Maven/Spring Boot 工程规范：版本管理、编码标准、日志与异常、接口与校验、数据访问、测试构建、配置与启动。Java/Spring Boot 项目编码时加载。
---

# Java Maven Spring Boot Project Specification

> Key words MUST / MUST NOT / SHOULD / MAY follow RFC 2119. Decisions marked below are **⚠️ DECISION GATE**
> operations that require an explicit developer choice.

## 1. Tech Stack and Version Management

1.1 Default to Java, Maven, and Spring Boot; choose exact versions by project compatibility, deployment
environment, and maintenance window.

1.2 Before creating a project, pin the JDK, Spring Boot, Maven, DB driver, and core framework versions.

1.3 Every directly imported third-party dependency MUST have a known version source.

1.4 Prefer Spring Boot Parent or an official BOM for compatible version management.

1.5 Dependencies managed by Parent/BOM MAY omit `version` only if the effective version is determinable from
dependency management.

1.6 Directly declared dependencies not under unified management MUST pin their version in `pom.xml` or dependency
management.

1.7 MUST NOT use SNAPSHOT, dynamic ranges, or unevaluated latest versions as production dependencies.

1.8 MUST NOT upgrade core frameworks, swap dependencies, or exclude transitive dependencies just to fix a compile
error.

1.9 Confirm reuse of existing capabilities before adding a dependency.

1.10 On dependency conflicts, inspect the dependency tree and explain the source and adjustment rationale.

1.11 Multi-module projects MUST unify versions/build plugins via parent POM, `dependencyManagement`, and
`pluginManagement`.

1.12 **⚠️ DECISION GATE:** a version upgrade MUST be presented as an explicit risk assessment (compatibility, API
changes, migration, security) with options, for developer decision. Never decide and proceed on your own.

## 2. Coding Standards

2.1 Follow Java naming: UpperCamelCase for classes/interfaces, lowerCamelCase for methods/variables,
UPPER_SNAKE_CASE for constants.

2.2 One public class per source file.

2.3 Use constructor injection; avoid field injection without reason.

2.4 MUST NOT use raw-type collections, unchecked casts, or vague `Object` in business code.

2.5 Money MUST use BigDecimal or an explicit fixed-point scheme; never float/double for exact amounts.

2.6 Choose Java Time API types by business semantics; unify timezone rules. **⚠️ DECISION GATE:** if the timezone
policy is uncertain, tell the developer explicitly and let them decide — do not guess.

2.7 MUST NOT use Lombok `@Data` to generate all getters/setters/equals/hashCode on domain entities without reason.

2.8 Decide mutability and equality per the responsibility of domain entities, value objects, DTOs, and persistence
objects.

2.9 MUST NOT put all business rules in Controller, Mapper, Entity setters, or common utils.

2.10 Use finer layering; e.g., put enums in a dedicated `enum` package.

2.11 Separate interfaces and implementations; e.g., `AService` interface and `AServiceImpl` in `service/impl`.

2.12 Write a doc comment on every class. **⚠️ DECISION GATE:** the `@author` value comes from
`.ai/project.md` §5 (environment quirks) or from the developer's answer at project start — ask, and never
carry a remembered name from another repository.

2.13 Four config files: `application.yml` (Spring Boot default), `application-dev.yml`, `application-prod.yml`,
`application-test.yml`. Default active profile is prod; activate dev via command (do not change prod activation in
`application.yml`); tests use test.

2.14 **⚠️ DECISION GATE:** Maven profile defaults to local machine; ask explicitly whether to use local or another
path.

2.15 **⚠️ DECISION GATE:** the base package is whatever `.ai/project.md` §1 records (`base package / namespace`).
Ask once at project start and write it there; never default to another repository's package.

2.16 Encapsulate request and response bodies.

2.17 Use separate packages for config, AOP, etc.

2.18 If a large layer package has too many classes, sub-package by business semantics. For CRUD: one class if
methods are few, several if many, split by business semantics if excessive.

## 3. Logging and Exceptions

3.1 Use SLF4J API; prefer Spring Boot's default logging implementation.

3.2 Log business entry, key state transitions, external call results, and important failures as needed — not
mechanically at every method.

3.3 Use parameterized placeholders; avoid unnecessary string concatenation.

3.4 Pass the exception object for error logs, e.g. `log.error("order processing failed, orderId={}", orderId,
exception)`.

3.5 MUST NOT repeat the same exception's full stack trace.

3.6 Web projects MUST configure a unified exception handler, e.g., `@RestControllerAdvice`.

3.7 Business exceptions MUST carry a clear error code and business meaning; use a `BusinessException` base that
business exceptions extend.

3.8 MUST NOT return stack traces or internal error details to clients.

3.9 Provide a logging config file; file logging in production needs rotation, retention, and capacity limits.

3.10 **⚠️ DECISION GATE:** ask explicitly whether to use MDC (or equivalent) for requestId/traceId, and ensure
correct propagation and cleanup in thread pools and async tasks.

## 4. Interfaces and Validation

4.1 Controller only handles protocol adaptation, parameter intake, basic validation, and calling application
services.

4.2 Use Jakarta Bean Validation for request format, required fields, and basic constraints.

4.3 Business constraints MUST be re-checked in the application/domain layer; frontend validation is not
authoritative.

4.4 Keep request DTO, response DTO, domain object, and DB entity distinct by boundary; MUST NOT share one object by
default.

4.5 MUST NOT expose DB entities directly as request/response objects.

4.6 API needs a unified error-response structure, status-code policy, and paging convention.

4.7 For create/update/delete, define authentication, idempotency, concurrency, and duplicate-request handling.

4.8 External APIs need explicit timeout, failure handling, compatibility, and rate-limiting.

## 5. Database Access

5.1 Encapsulate data access in Repository/DAO/Mapper components.

5.2 MUST NOT write SQL directly in Controller or domain entities.

5.3 Use parameter binding; never concatenate external input into SQL.

5.4 Design primary keys, indexes, unique constraints, and foreign keys from actual queries, constraints, and data
volume.

5.5 Evaluate execution plans and index effectiveness for high-frequency queries.

5.6 Keep DB fields, Java types, and business meaning consistent.

5.7 Manage schema changes through versioned migration scripts, not manual DB edits.

5.8 Keep transaction boundaries clear; for multi-operation flows, evaluate consistency, lock scope, isolation
level, and rollback.

5.9 MUST NOT run needless long transactions calling slow external HTTP services.

5.10 Batch operations MUST consider SQL count, memory, and transaction size.

## 6. Testing and Build

6.1 Prefer JUnit 5 for unit tests, plus project-appropriate tooling.

6.2 Add integration tests for Repository, transactions, DB mapping, and Spring config based on risk.

6.3 Isolate external systems via interfaces or test doubles; unit tests MUST NOT depend on production.

6.4 New business logic MUST cover main success path, boundaries, and failure paths.

6.5 Ensure the Maven project builds and tests with standard commands (`mvn test`, `mvn verify`).

6.6 Run applicable tests/builds after changes; explain clearly when they cannot run.

6.7 Configure reasonable code formatting, static checks, and test reports.

## 7. Configuration and Startup

7.1 Use `application.yml`/`application.properties` for configuration.

7.2 Use Spring Profiles to separate dev, test, and production.

7.3 Inject passwords, keys, and production connection info via environment variables, secret management, or secure
config. For dev only, the dev config file MAY set them directly.

7.4 Validate critical config at startup; MUST NOT serve with missing key parameters.

7.5 Provide clear startup/build commands and environment instructions.
