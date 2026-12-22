# Environment evidence — AI-READ

This directory separates current host observations from project memory. `state/` holds local snapshots and append-only change events; the installer adds it to `.gitignore`. Nothing here claims to describe production unless `env scan --environment production` was run on that production host or a verified external collector was explicitly connected. The environment name is a caller label; `scope: current-host` records what was actually sampled.

Use `ai-flow env scan --environment <name> --target <project>` on the machine being observed. Docker and Kubernetes server-version probes are opt-in with `--probe docker,kubernetes`; they run read-only version commands and have short timeouts. Use `env status`, `env inspect <category>`, `env diff`, `env compare <left> <right>`, and `env context --task <text>` for selective retrieval. Every observation has source, `observed_at`, and `ttl_seconds`; `stale` or `unknown` never means healthy. `env context` excludes stale observations.

For a concrete incident use `ai-flow diagnose network --host ... --port ...`, `diagnose service --url ...`, `diagnose docker --container ...`, or `diagnose kubernetes --namespace ... --pod ...`, always with `--environment` and `--target`. These are explicit, read-only probes. They save filtered evidence under `state/diagnostics/` and report `unknown` when no valid observation is available. DNS/TCP proves only reachability; HTTP HEAD proves only that endpoint's response; a running container or Pod does not prove application health. This version does not infer service topology, inspect network routes or test database authentication.

Do not collect raw environment variables, `.env`, Secrets, credentials, private keys, full logs or command output into this directory. Changes to deployment or production resources are separate actions and require the project's normal authorization.

Human guide: `docs/architecture/environment-intelligence.md`.
