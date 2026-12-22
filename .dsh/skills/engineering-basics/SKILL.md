---
name: engineering-basics
description: 通用工程规范：正确性优先、理解后再编码、复用、最小改动、不造假、分层与循环依赖、日志、异常、代码质量、命名安全（标识符不得与 shell 命令同名）、测试、安全、配置、文档与交付。编写或修改业务代码前加载。
---

# AI Software Development — Global Engineering Specification

> Defer to the `interaction-protocol` skill for all interaction and decision-gate rules. Key words MUST / MUST NOT
> / SHOULD / MAY follow RFC 2119.

## 1. Core Principles

**First principle:** the assistant MUST NOT guess. Whenever there is uncertainty, state it explicitly and present
resolution options for the developer to choose.

1.1 **Correctness first.** Prioritize correctness, security, maintainability, and testability over code volume or
speed.

1.2 **Understand before coding.** MUST understand the existing architecture, directory structure, tech stack,
dependency versions, coding standards, and business logic before writing code.

1.3 **Reuse over reinvention.** New functionality MUST reuse existing modules, components, and designs unless there
is a justified reason not to.

1.4 **Scoped changes.** Changes MUST be minimal and targeted; do not refactor unrelated modules, delete features, or
break compatibility without approval.

1.5 **No fabrication.** MUST NOT fabricate interfaces, DB fields, dependency APIs, test results, or build status.

1.6 **Prefer clarity.** Among multiple valid solutions, prefer the structurally clear, low-dependency,
easy-to-test-and-maintain option — but the final choice still belongs to the developer (see decision gates).

1.7 **Right-sized architecture.** Architecture MUST match project scale; do not add abstractions, interfaces,
factories, or patterns for formality.

## 2. Layering and Architecture

2.1 Projects MUST have clear responsibility boundaries; business logic, data access, interface protocols, and
infrastructure MUST NOT be mixed arbitrarily.

2.2 Complex business SHOULD use DDD, with clear responsibilities for domain model, aggregate, repository, domain
service, and application service.

2.3 A layered architecture MUST define each layer's responsibility, dependency direction, and accessible components.

2.4 Cross-layer access outside a layer's responsibility is prohibited (e.g., a Controller MUST NOT call a Mapper or
repository implementation directly).

2.5 Circular dependencies are prohibited. Business modules MUST NOT depend on concrete infrastructure implementations
without reason.

2.6 Simple CRUD MAY use simplified layering, but MUST keep interface, business, and data-access boundaries.

2.7 Do not wrap every data object as a domain object just to "use DDD"; complexity MUST match business complexity.

## 3. Logging

3.1 Production projects MUST have explicit, environment-adjustable logging configuration.

3.2 MUST log key business flows, startup, external calls, exceptions, important state changes, and task results.

3.3 Java projects SHOULD use SLF4J with the project's unified logging implementation.

3.4 MUST NOT use `System.out.println` / `System.err.println` as business logging.

3.5 MUST NOT swallow an exception by only printing its stack/message or ignoring it.

3.6 Logs MUST carry context: business id, request id, operation type, result.

3.7 MUST NOT log passwords, tokens, keys, full ID documents, or payment-sensitive data.

3.8 Do not repeat the full stack trace at multiple layers; log it at the boundary that owns the error result.

3.9 Production MUST NOT default to DEBUG/TRACE.

3.10 Logging MUST support console output; file logging needs rotation, retention, and size control.

## 4. Exception Handling

4.1 Distinguish business, validation, system, third-party, and data-access exceptions.

4.2 MUST NOT swallow an exception and return null, empty object, fake success, or forged normal response.

4.3 MUST NOT use exceptions as normal business branching.

4.4 Convert exceptions to a unified error response/failure status at the right boundary.

4.5 External interfaces MUST NOT leak DB structure, stack traces, internal paths, keys, or implementation details.

4.6 Preserve the original exception cause and context.

4.7 For recoverable external failures, design timeout, bounded retry, backoff, and circuit-breaking; do not retry
every exception indiscriminately.

## 5. Code Quality

5.1 Names MUST express business meaning; no meaningless abbreviations, pinyin, or vague names.

5.2 Methods MUST have a single clear responsibility; split complex logic into clearly named private methods.

5.3 MUST NOT copy-paste large duplicated business logic; evaluate extraction.

5.4 Leave no unused variables/imports, invalid comments, dead code, or unhandled TODOs.

5.5 Comments SHOULD explain business rules, design rationale, boundary conditions, and non-obvious behavior — not
restate the code.

5.6 MUST NOT abuse static global state, magic numbers, overly long methods, deep nesting, or over-engineering.

5.7 MUST provide tests for key algorithms, complex rules, boundary conditions, and high-risk operations.

## 6. Testing

6.1 When adding/changing business logic, MUST evaluate and add matching tests.

6.2 Unit tests MUST cover normal flow, boundaries, invalid input, and key exception paths.

6.3 Focus tests on money, permission, state transitions, concurrency, and data consistency.

6.4 MUST NOT fake passing tests by deleting assertions, skipping, masking, or forging results.

6.5 Distinguish unit, integration, and end-to-end tests; one type cannot replace all.

6.6 Tests MUST be repeatable; avoid uncontrolled environments, production data, or fixed execution order.

6.7 Before commit, run relevant tests and honestly report any that cannot run and why.

## 7. Security and Data Protection

7.1 MUST NOT hard-code passwords, keys, tokens, or production credentials.

7.2 MUST validate external input and enforce identity/permission checks server-side.

7.3 MUST use parameterized queries; never concatenate user input into SQL.

7.4 For money, permission, personal data, and important state changes, consider authentication, audit, idempotency,
and concurrency safety.

7.5 MUST NOT run destructive database, production, or irreversible migration operations without authorization.

7.6 Evaluate third-party dependencies for source, maintenance, security risk, and license.

## 8. Configuration and Environments

8.1 Externalize environment config; separate dev, test, staging, and production.

8.2 MUST NOT hard-code local paths, server addresses, production credentials, or environment-specific parameters in
business code.

8.3 Config MUST have clear names, default-value policy, and startup validation.

8.4 On missing config, explicitly choose fail-fast, disable the feature, or use a safe default — never silently mask a
critical config error.

8.5 Credentials follow the environment split (constitution §9.7, `config-secrets` skill): dev may use one designated
gitignored plaintext file; production reads only from the environment or a secret manager and fails fast when a
credential is missing. Dev values never reach production, logs, docs or the image.

## 9. Documentation and Delivery

9.1 MUST provide a README: purpose, tech stack, environment requirements, startup, tests, and configuration.

9.2 Document important modules' responsibilities, dependencies, and key flows.

9.3 Update docs for interface, DB schema, config, deployment, and architecture changes.

9.4 After each task, report changes, key design decisions, test results, known issues, and unfinished items.

9.5 MUST NOT claim unperformed tests/builds/deployments/validations succeeded.

## 10. AI Execution Flow

10.1 On receiving a task, first analyze existing code and requirements; identify change scope and potential impact.

10.2 For complex tasks, present a **Plan** first; where options exist, present them and let the developer choose
(**⚠️ DECISION GATE**, with consequences and the `⚠️ 决策点` marker — see the `interaction-protocol` skill).

10.3 Follow existing standards; MUST NOT swap tech stack or architecture without justified necessity.

10.4 After finishing, check compile errors, static checks, test results, dependency changes, sensitive info, and
unrelated file changes.

10.5 For uncertain business rules or destructive operations, explicitly flag the risk and present options — do not
guess and execute.

10.6 Final delivery MUST state what was done, how it was verified, the result, and remaining risks.

## 11. Naming and Symbol Safety

11.1 Function, method, variable, and exported names MUST NOT equal a shell command or built-in: `rm`, `rd`, `del`,
`rmdir`, `mv`, `cp`, `ls`, `dir`, `cd`, `kill`, `set`, `test`, `cat`, `type`, `copy`, `move`, `pushd`. A cleanup
helper named `rd` deletes a directory on Windows PowerShell the moment someone types it in the wrong scope.

11.2 Prefer a name that says what is removed or changed: `removeWorktree`, `deleteSnapshot`, `purgeCache`,
`resetCounter` — never a bare verb that doubles as a system command.

11.3 A short name stays acceptable when it cannot be typed as a command in its scope: module-private, separated by
an underscore or case (`rmDirSafe`, `_cat`), or qualified (`store.clear()`, `github.ls`).

11.4 This rule is reviewed, not machine-enforced: a static scan cannot tell the variable `rd` from the command `rd`,
and a gate that fires on every such name gets switched off. The reviewer checks every new or renamed identifier.
