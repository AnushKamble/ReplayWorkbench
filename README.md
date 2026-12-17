# ReplayWorkbench

**Capture HTTP failures, redact secrets before persistence, and replay requests against target environments with deterministic response diffs.**

ReplayWorkbench is a local-first, single-user API failure capture and regression-replay workbench built with Node.js (JavaScript ESM), Fastify, PostgreSQL, and React. Instead of copying `curl` commands by hand and risking leaked credentials in logs or bug tickets, developers route requests through a project-scoped capture proxy that strips sensitive headers and JSON fields in memory before writing to PostgreSQL, then replay sanitized requests via a leased background worker to inspect status, JSON structural diffs, assertion outcomes, and latency.

![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Vitest](https://img.shields.io/badge/Tests-Unit%20%2B%20PG%20Integration%20%2B%20E2E-6E9F18)

<p align="center">
  <img src="docs/screenshots/05-replay-comparison-diff.png" alt="ReplayWorkbench Replay Comparison showing 500 to 200 status transition and JSON path diff" width="900" />
</p>

---

## Table of Contents

- [Screenshots](#screenshots)
- [Problem Statement & Motivation](#problem-statement--motivation)
- [Implemented Features](#implemented-features)
- [Technology Stack](#technology-stack)
- [System Architecture](#system-architecture)
- [How It Works](#how-it-works)
- [Benchmarks & Engineering Performance](#benchmarks--engineering-performance)
- [Getting Started](#getting-started)
- [Usage Guide](#usage-guide)
- [Testing](#testing)
- [Security & Reliability](#security--reliability)
- [Limitations & Future Improvements](#limitations--future-improvements)
- [Project Structure](#project-structure)
- [License](#license)

---

## Screenshots

All screenshots below were captured from the live running application against local PostgreSQL 16 and synthetic v1/v2 fixture services.

| View | Preview |
|---|---|
| **Project Setup & Proxy Endpoint (Dark Mode)** — Create a project bound to an upstream base URL and copy its scoped capture proxy route. | ![Project Setup](docs/screenshots/01-project-setup-dark.png) |
| **Redaction Rules & Replay Environments** — Configure custom header and JSON path (`$.field`) redaction rules alongside target replay environments. | ![Project Settings](docs/screenshots/02-project-settings-redaction.png) |
| **Captures Browser** — Filter captured exchanges by method, status, date range, or path with stable `(created_at, id)` cursor pagination. | ![Captures List](docs/screenshots/03-captures-list.png) |
| **Sanitized Capture Detail** — Inspect stripped headers, `[REDACTED]` JSON payloads, SHA-256 metadata, and a secret-free `curl` template. | ![Capture Detail](docs/screenshots/04-capture-detail-redacted.png) |
| **Deterministic Replay Comparison** — View worker job state, HTTP status delta (`500 → 200`), structural JSON path diffs, latency, and assertion results. | ![Replay Comparison](docs/screenshots/05-replay-comparison-diff.png) |

---

## Problem Statement & Motivation

Reproducing API regressions usually means copying failing requests out of logs or browser devtools, manually scrubbing `Authorization` tokens and cookies, and re-running them against a local fix. That manual loop loses request context, risks persisting raw credentials in tickets or databases, and makes before/after response comparison ad hoc.

ReplayWorkbench solves this for individual developers and small API teams by combining:
- **Scoped forward capture** with strict size/time bounds (never an open arbitrary proxy).
- **Fail-closed, pre-persistence redaction** so secrets are removed in memory before any database write or log line.
- **Transactional, idempotent replay** backed by a PostgreSQL `FOR UPDATE SKIP LOCKED` worker queue with lease recovery.
- **Deterministic structural comparison** that separates status/JSON/header changes from volatile latency and headers.

---

## Implemented Features

### Capture & Pre-Persistence Redaction
- **Project-Scoped Capture Proxy (`/capture/:projectId/*`):** Forwards only to the project's configured `upstream_base_url`, strips hop-by-hop headers, enforces bounded request/response streaming (`256 KiB` default, `1 MiB` hard cap), and returns `X-ReplayWorkbench-Capture-Id` only after DB commit succeeds.
- **Always-Protected Headers:** `Authorization`, `Proxy-Authorization`, `Cookie`, and `Set-Cookie` are unconditionally stripped before persistence, logging, and replay.
- **Custom Redaction Rules:** Supports header rules and a documented JSON path selector grammar (`$.user.tokens[0].secret`).
- **Fail-Closed Malformed JSON:** If a JSON body cannot be parsed for redaction, the body is discarded (`body_state = 'unparseable_discarded'`) rather than stored unredacted.
- **Distinguishable Outcomes:** Upstream responses, network errors (`502`, `upstream_error`), and timeouts (`504`, `timeout`) are recorded explicitly.

### Browsing & Filtering
- **Multi-Filter Querying:** Filter captures by HTTP method, response status, UTC timestamp range (`from`/`to`), and normalized path substring (`q`).
- **Stable Cursor Pagination:** Keyset pagination over `(created_at DESC, id DESC)` prevents duplicates or skipped rows during concurrent inserts.

### Idempotent Replay, Worker & Comparison
- **Idempotency Keys:** `POST /api/v1/captures/:captureId/replays` requires an `Idempotency-Key` header (`1..128` printable ASCII chars). Repeating the same key and target returns the existing job; reusing a key with a different target returns `409 Conflict`.
- **Leased PostgreSQL Worker:** Claims queued jobs—or stale running jobs whose `lease_until < now()`—using `SELECT ... FOR UPDATE SKIP LOCKED`, with bounded concurrency (`WORKER_CONCURRENCY=2`) and queue depth (`MAX_QUEUED_JOBS=100`).
- **Deterministic Comparison & Assertions:** Compares HTTP status, allowlisted headers (default `content-type`), and structural JSON diffs (`added`, `removed`, `changed` paths) or bounded UTF-8 text excerpts. Supports `status_equals` and `json_path_equals` assertions.

### UI & Access Control
- **Responsive React UI:** Light and dark mode (`localStorage` + `prefers-color-scheme`), keyboard-accessible controls, `aria-live` job polling, and mobile navigation down to `360px`.
- **Optional Owner Authentication:** When `OWNER_API_TOKEN` is configured (mandatory for non-loopback binding), `/api/v1/*` and `/capture/*` enforce timing-safe token verification and the UI presents a `sessionStorage`-backed Sign In screen.

---

## Technology Stack

| Category | Technology | Role in ReplayWorkbench |
|---|---|---|
| **Frontend** | React 19, Vite 6, CSS custom properties | Single-page developer UI with light/dark theme, filterable captures table, sanitized inspector, and polling diff view |
| **Backend** | Node.js (v24 ESM), Fastify 5, `@fastify/cors`, `@fastify/helmet`, `@fastify/rate-limit` | Modular monolith serving `/api/v1/*` REST endpoints and `/capture/*` bounded HTTP proxy |
| **Validation** | Zod 4 (`@replayworkbench/contracts`) | Shared request/query/rule schemas, JSON path grammar validation, and environment config validation |
| **Database** | PostgreSQL 16, `pg` | Relational persistence for projects, environments, redaction rules, bounded `BYTEA` captures, leased `replay_jobs`, `replay_results`, and `assertions` |
| **Testing & Tooling** | Vitest, Playwright, ESLint, Prettier | Unit tests, real-PostgreSQL integration/security tests, desktop + `360px` E2E browser tests, and static checks |
| **Infrastructure** | pnpm workspaces, Docker Compose, Render Blueprint (`render.yaml`) | Monorepo management, local container orchestration config, and cloud deployment blueprint |

---

## System Architecture

```mermaid
flowchart LR
  Browser["React + Vite UI"] -->|"HTTP JSON (/api/v1)"| API["Fastify API"]
  Client["Client / cURL"] -->|"Routed HTTP (/capture/:projectId)"| Proxy["Bounded Capture Proxy"]
  Proxy -->|"DNS-pinned HTTP (no redirects)"| Upstream["Configured Upstream API"]
  Proxy -->|"Sanitized exchange"| DB[("PostgreSQL 16")]
  API -->|"CRUD & Idempotent Job Row"| DB
  Worker["Replay Worker"] -->|"FOR UPDATE SKIP LOCKED + Lease"| DB
  Worker -->|"SSRF-checked HTTP (no captured auth)"| Target["Target Environment"]
  Worker -->|"Bounded Result"| DB
```

- **`apps/api`:** Fastify modular monolith hosting project/redaction/environment routes, capture query routes, replay enqueue/comparison routes, and the scoped `/capture/:projectId/*` proxy.
- **`apps/worker`:** Standalone polling worker claiming queued or stale-leased `replay_jobs` from PostgreSQL, executing SSRF-validated replays, and writing `replay_results`.
- **`apps/web`:** React + Vite SPA communicating directly with `apps/api`.
- **`packages/contracts`:** Shared Zod schemas, protected header lists, and error envelope formatter (`{error:{code,message,requestId,details?}}`).
- **`packages/test-fixtures`:** Deterministic local synthetic HTTP fixture server (`v1` defect mode, `v2` fixed mode, `/slow`, `/error`, `/binary`, `/oversize`, `/html-xss`, `/redirect-escape`).

---

## How It Works

### 1. Capture & In-Memory Redaction Flow

```mermaid
sequenceDiagram
  participant C as Client
  participant P as Capture Proxy
  participant U as Upstream API
  participant D as PostgreSQL
  C->>P: POST /capture/:projectId/api/orders
  P->>P: Validate method, bounds (<=256 KiB), DNS/IP policy
  P->>U: Forward request (hop-by-hop stripped)
  U-->>P: Response (bounded stream, timeout enforced)
  P->>P: Strip protected headers & redact JSON paths in memory
  P->>D: INSERT sanitized capture + SHA-256 metadata
  P-->>C: Upstream response + X-ReplayWorkbench-Capture-Id
```

### 2. Idempotent Replay & Lease Recovery Flow

```mermaid
sequenceDiagram
  participant UI as React UI
  participant A as Fastify API
  participant D as PostgreSQL
  participant W as Replay Worker
  participant T as Target Environment
  UI->>A: POST /captures/:id/replays (Idempotency-Key)
  A->>D: INSERT ... ON CONFLICT (capture_id, idempotency_key)
  A-->>UI: 202 Queued (or 200 existing / 409 fingerprint mismatch)
  W->>D: Claim queued or expired-lease job (SKIP LOCKED)
  W->>T: Replay sanitized request (no auth/cookies, redirects off)
  T-->>W: Response or timeout
  W->>D: Tx: INSERT replay_results + UPDATE replay_jobs terminal state
  UI->>A: Poll GET /replays/:replayId
  A-->>UI: Status, comparison diff, assertion outcomes
```

---

## Benchmarks & Engineering Performance

Measured locally using `node benchmarks/scripts/run-benchmarks.js` (raw output saved in [benchmarks/results/2026-12-17-c530c7.json](benchmarks/results/2026-12-17-c530c7.json)).

**Environment:** Windows 11 (`win32 10.0.26300`), AMD Ryzen 9 8940HX (32 cores), 15.21 GiB RAM, Node.js `v24.15.0`, PostgreSQL `16` (`127.0.0.1:5432`).

| Metric | Target | Measured Result | Workload & Notes | Target Met? |
|---|---|---|---|---|
| **Capture Proxy Overhead** | Added `p95 <= 50 ms` | **Median added `p95`: `0.149 ms`** (runs: `2.771 ms`, `0.131 ms`, `0.149 ms`; median added `p50`: `0.114 ms`) | 500 sequential 1 KiB JSON requests direct vs. proxy × 3 runs (20 warmup) | Yes |
| **Capture List Query (10k rows)** | `p95 <= 100 ms` | **`p50: 2.356 ms`**, **`p95: 2.839 ms`** (max `8.307 ms`); `EXPLAIN ANALYZE`: `0.066 ms` | 100 sequential filtered cursor queries over 10,000 seeded captures | Yes |
| **Redaction Invariant** | `100%` sentinels absent | **100% absent** from raw DB `BYTEA`/`jsonb` and logs | Verified via `security.unit.test.js` and `app.integration.test.js` | Yes |
| **Replay Correctness** | `>= 99/100` outcomes | Verified functionally (v1→v2, idempotency, 409, timeout) | 100-variant batch script not run separately | Functional only |
| **Worker Lease Recovery** | Reclaim within `lease + 5s` | Verified functionally (expired lease reclaimed, 1 result) | Timed process-kill loop not run separately | Functional only |

> **Note:** These are single-user local-machine measurements against a local synthetic fixture and local PostgreSQL instance, not production load claims.

---

## Getting Started

### Prerequisites
- **Node.js** `>= 22.0.0` (tested on `v24.15.0`)
- **pnpm** `>= 10.0.0`
- **PostgreSQL 16** running on `127.0.0.1:5432` (or Docker Compose)

### Local Setup
1. **Clone and install dependencies:**
   ```bash
   git clone https://github.com/AnushKamble/ReplayWorkbench.git
   cd ReplayWorkbench
   pnpm install
   ```
2. **Configure environment:**
   ```bash
   cp .env.example .env
   ```
   Default `.env.example` sets `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/replayworkbench` and `ALLOW_LOCAL_TARGETS=true` for local synthetic fixtures.
3. **Create the database and run migrations:**
   ```bash
   psql -h 127.0.0.1 -U postgres -c "CREATE DATABASE replayworkbench;"
   pnpm migrate
   ```
4. **Start all services (fixtures, API, worker, and web UI) in one terminal:**
   ```bash
   pnpm dev
   ```
   - Web UI: `http://127.0.0.1:5173`
   - API & Proxy: `http://127.0.0.1:3001`
   - Synthetic Fixtures: `http://127.0.0.1:4011` (`v1` defect) and `http://127.0.0.1:4012` (`v2` fixed)

### Cloud Deployment (Optional)
A Render Blueprint is provided in [`render.yaml`](render.yaml) (`ALLOW_LOCAL_TARGETS=false`, `API_HOST=0.0.0.0`, `ALLOW_NON_LOOPBACK_BIND=true`, and auto-generated `OWNER_API_TOKEN`). No public instance is currently live.

---

## Usage Guide

1. **Create a project:** Open `http://127.0.0.1:5173`, enter a project name (e.g., `Orders API`) and upstream URL `http://127.0.0.1:4011`, then click **Create Project**. Copy the generated proxy URL (`http://127.0.0.1:3001/capture/<PROJECT_ID>/`).
2. **Configure redaction & environments:** In **Project Settings**, add a `json_path` rule for `$.secretToken` and save. Under **Replay Target Environments**, add `v2-fixed` pointing to `http://127.0.0.1:4012`.
3. **Send a failing request through the proxy:**
   ```bash
   curl -i -X POST "http://127.0.0.1:3001/capture/<PROJECT_ID>/api/orders" \
     -H "Authorization: Bearer demo-sentinel-jwt" \
     -H "Content-Type: application/json" \
     -d '{"item":"notebook","secretToken":"demo-sentinel-secret"}'
   ```
4. **Inspect & replay:** Open **Captures**, select the `POST /api/orders` row to confirm `Authorization` is absent and `secretToken` is `[REDACTED]`, select `v2-fixed`, and click **Replay Request** to view the `500 → 200` status and JSON diff.

---

## Testing

All automated checks were executed against real PostgreSQL 16 and local synthetic fixtures:

| Suite | Command | Verified Result |
|---|---|---|
| **Lint** | `pnpm lint` | Passed (0 errors) |
| **Syntax Check** | `pnpm typecheck` | Passed (31 JS files via `node --check`) |
| **Unit Tests** | `pnpm test` | Passed (13/13 tests: destination policy, headers, redaction, diff, assertions, cursor, config guards) |
| **Integration & Security** | `pnpm test:integration` | Passed (6/6 tests against PostgreSQL 16: CRUD, DB/log sentinel proof, malformed JSON discard, caps/timeouts, cursor stability, idempotency/409/lease recovery, `OWNER_API_TOKEN` 401 enforcement) |
| **End-to-End (Playwright)** | `pnpm test:e2e` | Passed (2/2 tests: `desktop` 1280×800 and `mobile-360` 360×740 full journey) |
| **Production Build** | `pnpm build` | Passed (`apps/web/dist/` built via Vite) |
| **Dependency Audit** | `pnpm audit --audit-level=high` | Passed (0 known vulnerabilities) |

---

## Security & Reliability

- **Loopback by default & fail-closed public guards:** `API_HOST` defaults to `127.0.0.1`. Binding non-loopback (`0.0.0.0`) is rejected at startup unless `ALLOW_NON_LOOPBACK_BIND=true`, `OWNER_API_TOKEN` (`>= 32` chars) is set, and `ALLOW_LOCAL_TARGETS=false`.
- **SSRF defense & DNS pinning:** When `ALLOW_LOCAL_TARGETS=false`, DNS answers resolving to loopback, private, link-local, cloud metadata (`169.254.169.254`), or IPv4-mapped IPv6 ranges are blocked, the validated IP is pinned on socket connection, and HTTP redirects are never followed.
- **No secret persistence or replay leakage:** Protected headers are stripped before DB writes, structured logs omit bodies/tokens, malformed JSON bodies are discarded, and captured credentials are never replayed.
- **XSS & SQL safety:** All SQL queries use parameterized bindings (`$1`, `$2`), Helmet CSP headers are enabled, and captured response bodies are rendered as escaped text.

---

## Limitations & Future Improvements

### Current Limitations
- Single-owner model (no multi-user accounts, RBAC, or encryption at rest).
- JSON path redaction supports dot/index paths (`$.a.b[0].c`); recursive wildcards (`$..*`) are not supported.
- Bodies exceeding `MAX_BODY_BYTES` (`256 KiB` default) are truncated (`body_state = 'truncated'`).
- Local Docker Compose ([`infra/docker-compose.yml`](infra/docker-compose.yml)) was validated as config/files, while runtime tests executed against native PostgreSQL 16.

### Planned Improvements
- Batch 100-replay correctness benchmark and timed worker crash-recovery benchmark script.
- OpenAPI / HAR export for captured sanitized fixtures.
- Multi-tenant authentication and per-workspace quotas if hosted as a shared team service.

---

## Project Structure

```text
ReplayWorkbench/
├── apps/
│   ├── api/                 # Fastify API, capture proxy, security policy, SQL migrations & tests
│   ├── worker/              # PostgreSQL FOR UPDATE SKIP LOCKED replay job worker
│   └── web/                 # React 19 + Vite UI (light/dark mode, captures, diff viewer)
├── packages/
│   ├── contracts/           # Shared Zod schemas, protected header lists, error envelope
│   └── test-fixtures/       # Deterministic local synthetic v1/v2 HTTP fixture server
├── benchmarks/
│   ├── scripts/             # Benchmark runner (capture overhead & 10k-row cursor latency)
│   └── results/             # Recorded JSON benchmark outputs
├── docs/screenshots/        # Live application screenshots
├── e2e/                     # Playwright desktop & 360px mobile E2E journey tests
├── infra/                   # Docker Compose and Node Dockerfile
├── scripts/                 # Single-command `dev.js` launcher and JS syntax checker
└── render.yaml              # Render Cloud deployment blueprint
```

---

## License

No license file has been added to this repository yet. All rights are reserved by the repository author until an explicit license is chosen.
