# Layerline: RFI workflow with layer-wise progress monitoring

Assignment 4 of the Full Stack Developer case study.

Contractors raise an RFI (request for inspection) for one road layer on a chainage range. Engineers schedule, inspect, then approve, reject, or approve part of the range. **Progress is worked out only from approved RFIs.** The server enforces the order in which layers are built along the chainage. Dashboards show planned against actual progress, stuck stretches and RFIs waiting for inspection.

All four variants (A curing time, B revoked approval, C realignment, D minimum length) are implemented and switched on, so any one of them can be shown.

![Strip view of a package](docs/screenshots/07-pkg1-before.png)

---

## 1. Run it (one command)

Needs Docker Desktop (or Docker Engine with Compose v2).

```bash
docker compose up --build
```

Open **http://localhost:8080**. The first start creates the database and loads sample data, which takes about a minute. The log says `RFI server listening` when it is ready.

Every sample user has the password **`Demo@123`**. The sign-in page has a button for each.

| User | Role | Packages |
|---|---|---|
| `contractor1` | Contractor (Sharma Infra) | PKG1 |
| `eng1`, `eng2` | Engineers | PKG1 (eng2 also PKG2) |
| `pm` | Project manager | all, read and plan |
| `contractor2`, `eng3` | Contractor, engineer | PKG2 (has the realignment) |
| `contractor3`, `eng4` | Contractor, engineer | PKG3 (has a revoked approval) |
| `admin` | Admin | users, packages, layers, rules, test clock |

**Run the automated tests in Docker**

```bash
docker compose --profile test run --rm tests
```

**Reset the sample data** (for example before a demo):

```bash
docker compose exec app node dist/seed.js --reset
```

**Start from nothing:** `docker compose down -v` removes the database volume.

### Without Docker (development)

Needs Node 20.19+ (or 22) and PostgreSQL 14+.

```bash
createdb rfi && createdb rfi_test
cd server && npm install && npm run dev            # API on :4000, migrates and seeds on first start
cd web && npm install && npm run dev               # web on :5173, proxies /api to :4000
cd server && npm test                              # 113 tests (uses the rfi_test database)
```

Set `DATABASE_URL` if PostgreSQL is not at `postgres://postgres:postgres@localhost:5432/rfi`, and `TEST_DATABASE_URL` for the tests.

---

## 2. The panel scenario, step by step

PKG1 is seeded exactly for it. GSB is approved on 10+000 to 10+500 and on 10+700 to 11+000; 10+500 to 10+700 was rejected. No WMM exists yet.

1. **Sign in as `contractor1` → Raise an RFI.** Package PKG1, layer WMM, 10+000 to 11+000. The check panel shows *"GSB not approved on 10+500 to 10+700"* before you submit. The server refuses it with the same message even if you call the API directly:
   ```
   422 {"error":{"code":"LAYER_BELOW_NOT_APPROVED","message":"WMM RFI cannot be raised: GSB not approved on 10+500 to 10+700", ...}}
   ```
2. Change *To* to **10+500** and select **Submit for inspection**. This creates `PKG1/WMM/0001`.
3. **Sign in as `eng1`** (another browser or a private window) → open the RFI → **Schedule inspection** → **Record inspection** → choose *Approve part of the range*, **10+000 to 10+300**, give a reason, select **Approve part**.
   PKG1's strip view now shows **WMM 0.300 km**. The rejected 10+300 to 10+500 has become `PKG1/WMM/0001/R1`, a draft for the contractor to correct.
4. **Two browsers, one RFI.** Sign in as `eng1` in one browser and `eng2` in another. Open the same *Inspected* RFI in both (PKG1 has two ready: `PKG1/SG/…` 12+000–12+500 and `PKG1/EMB/…` 13+000–13+500). Select **Approve** in both at the same moment. One succeeds. The other sees: *"Er. Priya Nair approved this RFI at 02 Dec 2026, 14:03, while you had it open. Your action was not applied. It is now Approved."* Exactly one approval is stored.

The same scenario is an automated test: `server/tests/integration/panel.test.ts`. It also fires 10 simultaneous approvals and checks there is exactly one winner.

---

## 3. What is built

### Core requirements

| # | Requirement | Where | Tests |
|---|---|---|---|
| 1 | **State machine on the server.** Only listed transitions, only by the right role, with the reason in the error | `server/src/domain/stateMachine.ts`, used by every action in `services/rfiService.ts` | `unit/stateMachine.test.ts` tries all 7×7×4 (status, action, role) combinations; `integration/workflow.test.ts` |
| 2 | **Layer rule along the chainage**, naming missing stretches; **no overlap** of open/approved RFIs on one layer | `domain/rules.ts` (`checkLayerBelow`, `checkOverlap`), checked on submit *and again on approval* | `unit/rules.test.ts`, `integration/panel.test.ts` |
| 3 | **Partial approval** splits the RFI; the rejected part becomes a new revision | `rfiService.ts` → `partly_approve` | `integration/workflow.test.ts` (approved part in the middle leaves two corrections) |
| 4 | **Progress only from approvals**, overlaps once; **strip view** coloured by status; click a stretch to list its RFIs | `domain/progress.ts`, `web/src/components/StripView.tsx` | `unit/progress.test.ts`, `integration/progress.test.ts` |
| 5 | **Planned against actual**: monthly plan upload, cumulative km over time, **days behind** per layer | `domain/schedule.ts`, `PackagePage.tsx` | `unit/schedule.test.ts` |
| 6 | **Stuck stretches** (approved over 30 days ago, next layer not started) and **RFIs waiting over 48 h** | `domain/progress.ts → stuckStretches`, `progressService.getStuck` | `integration/progress.test.ts` |
| 7 | **Two engineers at once**: one succeeds, the other gets a clear message | per-package advisory lock + `SELECT … FOR UPDATE` + optimistic `version` + DB exclusion constraints | `integration/panel.test.ts` (2 and 10 concurrent approvals, concurrent overlapping submissions) |
| 8 | **Audit trail**: who, what, old value, new value, when, for every change; tests for chainage logic and state machine | PostgreSQL triggers (`migrations/001_init.sql`); append-only | `integration/security.test.ts` proves UPDATE, DELETE and TRUNCATE on the audit log fail |

### Variants (all four)

| Variant | How it works | Configure |
|---|---|---|
| **A. Curing time** | The next layer can be requested on a stretch only after the lower layer's waiting time has passed since *that stretch's* approval. The error says when it will be ready. | Admin → *Layer order and curing* (stored in `layer.curing_hours`; seeded GSB 24 h, WMM 48 h, DBM 72 h) |
| **B. Revoked approval** | An engineer revokes part or all of an approved stretch (from the strip view) with the lab-test reason. Every upper-layer RFI on that stretch, at every layer above, is flagged *at risk*. Progress drops to match. Approving the lower layer again clears the flags automatically. | PKG3 is seeded with a failed GSB test on 4+200 to 4+400 |
| **C. Realignment** | Each package can have chainage equations, e.g. *at 14+600 the chainage jumps back to 14+450*. All maths uses true positions, so lengths, overlaps and the strip view stay correct. The repeated labels are written with a prime: `14+500'`. | PKG2; Admin → Packages |
| **D. Minimum length** | An RFI must cover at least 100 m, unless it exactly fills a shorter gap between approved stretches of the same layer. | Admin → Rules (0 switches it off) |

### Stretch goals

* **Km done as on any past date**: the *As on date* picker on the strip view, and `GET /api/packages/:id/progress?asOf=2026-11-01`
* **Weekly progress PDF per package**: *Weekly report (PDF)* on each package (strip, layer table, approvals of the week, stuck stretches, waiting RFIs)
* **Export the strip view as PNG**: *Save as PNG*

### Extras

* **Live rule check while raising an RFI**: the contractor sees every reason it would be refused (layer below, curing, overlap, minimum length) and a picture of the layer below, before submitting.
* **Test clock** (Admin → Test clock): move the server's time to show curing ending, RFIs going overdue, or stretches becoming stuck. Every rule and timestamp reads this clock.
* **Database safety nets**: PostgreSQL exclusion constraints make overlapping approvals, or overlapping open RFIs on one layer, impossible even if application code were wrong.
* **Realistic sample data generated through the real service layer**: ~290 RFIs over 5 months, with rejections, partial approvals and resubmissions. Every seeded record passed the same rules a user would.

---

## 4. Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React + Vite SPA<br/>strip view, dashboards, forms]
  end
  subgraph "app container (Node 22)"
    API[Express API<br/>auth, validation, routes]
    SVC[Services<br/>RFI workflow, progress, plan, admin]
    DOM[Domain - pure functions<br/>chainage, intervals, rules,<br/>state machine, progress, schedule]
    CLK[Clock<br/>real or test]
  end
  subgraph "db container"
    PG[(PostgreSQL 16<br/>exclusion constraints,<br/>audit triggers)]
  end
  UI -- "JSON over HTTPS<br/>httpOnly session cookie" --> API
  API --> SVC --> DOM
  SVC --> CLK
  SVC -- "one transaction per action<br/>advisory lock + row lock" --> PG
```

* **Domain layer (`server/src/domain`)**: pure TypeScript with no database. It holds every rule that can be wrong: interval maths, chainage parsing and realignment, the state machine, layer and curing rules, progress, schedule variance. This is where most tests are (72 unit tests, run in under a second).
* **Service layer (`server/src/services`)**: loads data, takes locks, applies domain rules, writes changes. Every write runs inside `withTx()`, which stores the user, the business action and the clock in transaction settings. The audit triggers read them.
* **API (`server/src/routes/api.ts`)**: thin. Validation uses zod; errors always look like `{ error: { code, message, details } }`, and `details.violations` lists every failed rule.
* **Web (`web/src`)**: React pages per screen; `StripView.tsx` is the main visual component.
* **One container** serves both the API and the built web app; a second runs PostgreSQL.

### How concurrency is handled

Every action that can change a chainage range follows the same steps in one transaction:

1. `pg_advisory_xact_lock(package)`: actions on the same package queue up; different packages run in parallel.
2. `SELECT … FOR UPDATE` on the RFI row.
3. Compare the client's `version` with the row's. If someone changed it, refuse with **who did what and when**.
4. Check the state machine and every rule *again*, then write and increment `version`.

Behind that, PostgreSQL **exclusion constraints** (`EXCLUDE USING gist … int4range(from_m, to_m) WITH &&`) make two active approvals, or two open RFIs, of one layer physically unable to overlap.

### Why this stack

| Choice | Why |
|---|---|
| **TypeScript on both ends** | One language, shared vocabulary; the compiler catches mismatched fields between API and UI. |
| **PostgreSQL** | Range types and exclusion constraints guard the overlap rule in the database itself; advisory locks give simple, correct serialisation; triggers give a tamper-proof audit trail; transactions keep a split (partial approval, revocation) all-or-nothing. |
| **Express + raw SQL (`pg`), no ORM** | The locking and SQL are visible and easy to reason about, which matters for the concurrency requirement and for making a live change quickly. |
| **React + Vite + Recharts** | Fast to build forms and interactive views; Recharts covers the small-multiple line charts; the strip view is plain HTML for full control and accessibility. |
| **Vitest + Supertest** | Unit tests for pure rules, and integration tests that run the real API against a real PostgreSQL, including true concurrent requests. |
| **Docker Compose** | One command to run everything with sample data, and the tests in the same environment. |

---

## 5. Data model

Chainage is stored as **integer metres of position along the actual road** (see §6). Ranges are half-open: `[from_m, to_m)`.

```mermaid
erDiagram
  company ||--o{ app_user : employs
  company ||--o{ package : "holds contract"
  package ||--o{ chainage_equation : "realignments (C)"
  app_user }o--o{ package : "user_package"
  package ||--o{ rfi : has
  layer ||--o{ rfi : "for layer"
  rfi ||--o{ rfi : "revision of (parent_id)"
  rfi ||--o{ approved_stretch : "approval creates"
  revocation ||--o{ approved_stretch : "revokes (B)"
  package ||--o{ plan_upload : has
  plan_upload ||--o{ plan_row : contains
  layer ||--o{ plan_row : "km per month"

  rfi {
    int id PK
    text rfi_number "PKG1/GSB/0042/R1"
    int base_no
    int revision
    int from_m
    int to_m
    text status
    bool is_correction "rejected part of a partial approval"
    int approved_from_m
    int approved_to_m
    bool at_risk "Variant B"
    int version "optimistic lock"
  }
  approved_stretch {
    int id PK
    int from_m
    int to_m
    timestamptz approved_at
    timestamptz revoked_at
    int split_from_id
  }
  layer {
    text code "EMB SG GSB WMM DBM BC"
    int seq "1 = bottom"
    int curing_hours "Variant A"
  }
  chainage_equation {
    int back_m "14600"
    int ahead_m "14450"
  }
  audit_log {
    bigint id PK
    timestamptz at
    text username
    text action "rfi.approve"
    text entity
    jsonb old_values
    jsonb new_values
  }
```

| Table | Purpose |
|---|---|
| `rfi` | One row per RFI **revision**. Lifecycle timestamps and who did each step, approved part, at-risk flag, `version`. |
| `approved_stretch` | **The only source of progress.** One row per approved stretch. A revocation never deletes: it closes the row (`revoked_at`) and re-creates the parts that stay approved with their original date, so "as on" dates stay right. |
| `revocation` | Variant B: stretch, reason, lab reference, who, when, and which RFIs it put at risk. |
| `layer` | Layer order (`seq`) and curing time (Variant A). |
| `package`, `chainage_equation` | Package limits and realignments (Variant C). |
| `plan_upload`, `plan_row` | Every monthly plan ever loaded; the latest one is used. |
| `setting` | Minimum RFI length (Variant D), overdue hours (48), stuck days (30), test clock offset. |
| `audit_log` | Append-only. Written by triggers on every table; `UPDATE`, `DELETE` and `TRUNCATE` raise an error. Passwords never appear in it. |

---

## 6. Key design decisions

* **Positions, not labels.** `12+300` is a label; the system stores the position in metres from the package start. Without realignment they are equal. With one, labels repeat, but positions never do, so overlap and length maths are always correct. Labels are only converted at the edges (`domain/chainage.ts`).
* **Half-open intervals** `[from, to)`. 10+000–10+500 and 10+500–10+700 touch but do not overlap, and their union has no gap.
* **"Sound" coverage** handles revocations. `sound[layer] = approved[layer] ∩ sound[layer below]`. Progress = length of sound coverage. Whatever is approved but not sound is *at risk*. The layer rule also uses sound coverage, so nothing can be built on an at-risk stretch.
* **The audit trail lives in the database**, written by triggers, so no code path can forget it and nobody can edit it.
* **Errors explain themselves.** Every refusal names the rule and the stretch, and the UI shows the server's message as is.

---

## 7. Assumptions

1. Chainage is entered as `km+mmm` (e.g. `12+050`) to the metre. A package is 0+000 to 20+000 unless the admin says otherwise.
2. An RFI covers `[from, to)`; RFIs that only touch do not overlap.
3. "Open" means Submitted, Scheduled or Inspected. A **Draft does not reserve a stretch**; all rules are checked when it is submitted.
4. The layer rule is checked when the RFI is submitted **and again when it is approved**, because the layer below may have been revoked in between.
5. **Partial approval** approves one continuous part. Whatever is left (one or two pieces) becomes a new revision of the same number (`/R1`, `/R2`) as a *Draft* for the contractor. Its range is fixed, and it cannot be deleted.
6. **Resubmitting** a rejected RFI creates a new revision (`/R1`) that goes straight to Submitted. The rejected revision stays as history. Each rejected revision can be resubmitted once.
7. The engineer may not approve beyond the RFI's range. *Approve part* with the whole range is refused ("use Approve instead").
8. Any engineer assigned to the package may schedule, inspect and decide. PM and admin can read everything but cannot act on RFIs. Contractors see only their company's packages; asking for another package's RFI returns 404, not 403, so its existence is not revealed.
9. **Waiting over 48 hours** is measured from the latest submission, for RFIs that are Submitted or Scheduled (not yet inspected).
10. **Stuck:** layer *k* approved more than 30 days ago where layer *k+1* has not *started*. Started means any non-draft RFI or approval of layer *k+1* covers it. Touching stuck pieces are merged and their idle days shown as a range.
11. **Planned km** grows linearly through each month. **Days behind** = today minus the date on which the plan expected the km already done. **Days ahead** = how many days until the plan expects the km already done.
12. Loading a plan replaces the current plan for the package; old uploads are kept. A layer's plan may not add up to more than the package length.
13. **Variant A:** curing is measured from the approval time of each approved piece; a range may be partly ready. The bottom and top layers have no curing time by default.
14. **Variant B:** any engineer on the package may revoke all or part of an approved stretch, with a reason. At risk applies to every layer above, open or approved. It clears automatically when the lower layer is approved again on that stretch. A revoked stretch shows as red on the strip.
15. **Variant C:** the second occurrence of a repeated chainage is written with a prime (`14+500'`). The jump point is shown with its back label (`14+600`). Chainage limits and equations are fixed once a package has RFIs.
16. **Variant D:** the minimum applies to new RFIs, not to revisions created by a rejection or partial approval. A shorter RFI must fill the gap *exactly*; package ends count as boundaries.
17. **As on a past date:** progress and approved stretches are exact for that date. Open RFIs are shown only for today, because past states of open RFIs are not reconstructed on the strip.
18. All times are stored in UTC and shown in IST.
19. The test clock is on by default for the demo. Set `ENABLE_TEST_CLOCK=false` on a shared server.
20. Real notifications (email/SMS) are out of scope.

---

## 8. Security

* Passwords hashed with bcrypt; login rate-limited; the same message for a wrong username or password.
* Session in an **httpOnly, SameSite=Lax** cookie (JWT, 10 h). The API also accepts `Authorization: Bearer <token>` (returned by login) for scripts and tests. A deactivated user is locked out on the next request.
* **CSRF**: state-changing requests must be `application/json`, which a cross-site form cannot send.
* Every query is parameterised; inputs validated with zod; security headers and a strict Content-Security-Policy via helmet; no stack traces in responses.
* Authorisation is checked on the server for every request: role, package assignment, and the state machine.

---

## 9. API overview

All under `/api`. Errors: `{ "error": { "code", "message", "details" } }`.

| Method & path | What |
|---|---|
| `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` | Session |
| `GET /rfis?packageId&layer&status&q&atRisk&overdue` | List (scoped to the user's packages) |
| `POST /rfis` `{packageId, layer, from, to, description, submit}` | Create a draft or create and submit |
| `POST /rfis/validate` | Live rule check (nothing is saved) |
| `GET /rfis/:id` · `PATCH /rfis/:id` · `DELETE /rfis/:id` | Detail (revisions, approvals, audit, allowed actions) · edit draft · delete draft |
| `POST /rfis/:id/actions/{submit,schedule,inspect,approve,reject,partly-approve,resubmit}` `{version, …}` | Workflow |
| `GET /packages/:id/{strip,progress}?asOf=` | Strip view and km per layer |
| `GET /packages/:id/stretch?layer&from&to` | RFIs and approvals on one stretch |
| `GET /packages/:id/planned-vs-actual` · `GET|POST /packages/:id/plan` | Plan and dashboard |
| `GET /packages/:id/stuck` | Stuck stretches and waiting RFIs |
| `GET|POST /packages/:id/revocations` | Variant B |
| `GET /packages/:id/report.pdf` | Weekly PDF |
| `GET /overview` · `GET /audit` · admin: `/users`, `/packages`, `/layers`, `/settings`, `/clock` | Other |

---

## 10. Project structure

```
docker-compose.yml, Dockerfile     one-command start; test profile
server/
  migrations/001_init.sql          schema, exclusion constraints, audit triggers
  src/domain/                      pure rules (chainage, intervals, rules, stateMachine, progress, schedule)
  src/services/                    rfiService, progressService, adminService, authService, reportService
  src/routes/api.ts                HTTP endpoints
  src/seed.ts                      sample data generated through the services
  tests/unit/                      72 tests of the pure rules
  tests/integration/               41 API tests against PostgreSQL (panel scenario, concurrency, variants, security)
web/src/
  components/StripView.tsx         the strip view
  pages/                           Overview, PackagePage, RfiList, RfiNew, RfiDetail, Admin, Audit, Login
docs/
  DEMO_SCRIPT.md                   3-5 minute recording script
  LIVE_CHANGE_GUIDE.md             where to change what, for the live change
  screenshots/
```

## 11. Hosting (optional)

The image is self-contained. On Render or Railway: create a PostgreSQL database, deploy this repo with the Dockerfile (target `app`), and set `DATABASE_URL`, a long random `JWT_SECRET`, `COOKIE_SECURE=true` and, optionally, `ENABLE_TEST_CLOCK=false`. The app migrates and seeds itself on first start.
