---
name: logging
description: 日志工程规范：日志配置、方法日志、级别语义、结构化与关联、SLF4J 实现。涉及日志/观测性/排障时加载。
---

# Logging Engineering Specification

> Key words MUST / MUST NOT / SHOULD / MAY follow RFC 2119.

## 1. Logging Configuration

1.1 Java projects MUST provide a maintainable logging config file, e.g., `logback-spring.xml`, matching the actual
logging implementation.

1.2 Define the enablement policy for console and file logging explicitly.

1.3 Projects with local file logging MUST configure rotation, per-file size limit, retention period, and total
capacity.

1.4 Log directory, filename, and level MUST be configurable; MUST NOT hard-code production log paths in business
code.

1.5 Avoid sensitive content in logs.

1.6 In containerized deployments, decide local file logging by the platform's collection mechanism to avoid
duplicate writes and disk exhaustion.

1.7 Dev MAY use DEBUG; production defaults to INFO with package-specific levels.

## 2. Method Logging

2.1 Do not log every method. Log only when it helps locate problems, trace flows, or audit operations.

2.2 Key business entries SHOULD log business id, operation type, and request correlation id when needed.

2.3 Key state changes SHOULD log object id, old state, new state, and result, without leaking sensitive fields.

2.4 External HTTP/RPC (non-DB) calls SHOULD log target system, elapsed time, result, and failure reason when needed.

2.5 Batch/scheduled tasks MUST log start, end, processed/success/failure counts, and elapsed time.

2.6 Business rejections, validation failures, and expected exceptions use a concise level; MUST NOT print full stack
traces for all of them.

2.7 Unexpected system exceptions MUST keep the full exception object, logged at the unified exception boundary.

2.8 MUST NOT repeat the same exception, and MUST NOT mechanically log method entry/exit at every layer.

## 3. Log Levels

- **ERROR** — unexpected system errors, failed critical tasks, infrastructure failures needing attention.
- **WARN** — recoverable anomalies, retries, degradation, states needing ops attention.
- **INFO** — key business events, task results, startup, important state changes.
- **DEBUG** — detailed context for development troubleshooting.
- **TRACE** — very fine-grained diagnostics, off by default.

Choose the level by actual event semantics; MUST NOT log everything at INFO or every exception at ERROR.

## 4. Structured Logging and Correlation

4.1 Web projects MUST have a unified request correlation ID propagated through responses, logs, and necessary async
calls.

4.2 Distributed systems SHOULD adopt standard distributed tracing rather than relying only on text search.

4.3 Log fields need consistent naming and format for search and analysis.

4.4 MUST NOT concatenate user input, request headers, or third-party responses into logs without validation.

4.5 Guard against log injection, sensitive data leakage, and oversized log content.

## 5. Code Implementation

5.1 Use SLF4J parameterized logging, e.g. `log.info("order created, orderId={}", orderId)`.

5.2 Pass the exception object to log the stack trace; MUST NOT log only `exception.getMessage()`.

5.3 MUST NOT manipulate log files directly in business code.

5.4 MUST NOT use logging as a substitute for exception handling, rollback, alerting, or failure-state updates.

5.5 For every new important business flow, check that its success, failure, and exception paths are observable.
