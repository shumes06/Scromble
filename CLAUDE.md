# CLAUDE.md — Scromble

Project conventions for Claude Code. Read this before every task. The full plan lives in `docs/ROADMAP.md`; this file is the operating manual.

---

## What this is

**Scromble** is a self-hosted Slack-equivalent for a single social group of ~50 people. One workspace, one Docker host, reached over a Cloudflare Tunnel. No multi-tenancy, no billing, no SSO, no enterprise anything.

**Smallness is a design constraint, not an accident.** When a choice is between the scalable option and the simple one, take the simple one and leave a note. 50 users fit in one process.

---

## Stack

| Layer | Choice |
|---|---|
| Monorepo | pnpm workspaces: `apps/api`, `apps/web`, `packages/shared` |
| API | Node 20+, TypeScript, Fastify, Socket.IO |
| DB | Postgres + Drizzle |
| Files | local Docker volume behind a `Storage` interface |
| Realtime | in-process, behind `EventBus` / `PresenceStore` interfaces |
| Web | React + Vite, TanStack Query, Zustand, Tailwind |
| Tests | Vitest (unit/integration), Playwright (e2e) |
| Deploy | Docker Compose: `api`, `web`, `postgres`, `cloudflared` |

**No Redis. No S3. No message queue. No Elasticsearch.** These are deliberate omissions for 50 users. The interfaces exist so they can be added later — do not add them now, and do not ask.

---

## Commands

```bash
pnpm dev              # everything, watch mode
pnpm test             # vitest, all packages
pnpm e2e              # playwright
pnpm lint             # eslint + tsc --noEmit
pnpm db:migrate       # apply migrations
pnpm db:seed          # dev fixture data
docker compose up     # full stack incl. tunnel
```

Run `pnpm lint && pnpm test` before declaring any task complete. Not "the tests I wrote" — all of them.

---

## Repo layout

```
apps/api/src/
  modules/<feature>/   route.ts  service.ts  events.ts  *.test.ts
  db/schema.ts  db/migrations/
  lib/                 auth, storage, eventbus, presence
apps/web/src/
  features/<feature>/  components, hooks
  lib/                 api client, socket client
packages/shared/src/   zod schemas + inferred types
docs/ROADMAP.md
```

One directory per feature, containing everything for that feature. Do not create `types/`, `utils/`, or `helpers/` dumping grounds.

---

## Non-negotiable rules

**Types flow one way.** Every wire payload is a Zod schema in `packages/shared`, and types are inferred from it. The client never redeclares a server type. If you find yourself writing an interface that already exists on the other side, import it instead.

**Every socket event has a REST twin.** WebSockets are an accelerator for live updates; a cold page load must work entirely over REST. A feature reachable only through a socket event is incomplete.

**Vertical slices, in order.** migration → service → route → socket event → shared schema → client hook → UI → tests. Do not build three layers of scaffolding before anything works end to end.

**Soft delete only.** Messages, users, and channels are never hard-deleted. `deleted_at` / `deactivated_at`. Hard deletion tears holes in shared history.

**One source of truth for unread state.** `channel_members.last_read_message_id`. Never a counter column, never a separate table. Counters drift.

**Migrations are append-only.** Never edit a migration that has run. Add a new one.

**Ask before scope.** If a task seems to require something outside its phase, stop and say so rather than building it.

---

## Security invariants

These are load-bearing. Violating one is a bug even if tests pass.

1. **No open signup.** `/signup` without a valid, unconsumed invite token returns 404 — not a form, not an error page.
2. **Only the CLI creates admins.** No web route grants the `admin` or `super_admin` role, ever.
3. **Role checks read the target, not just the caller.** An admin resetting a password must be refused when the target is an admin or the super-admin.
4. **Passwords:** Argon2id. Never logged, never returned by an API, never accepted as a CLI argument.
5. **Reset tokens:** stored hashed, single-use, 1-hour expiry, consumption invalidates all of that user's sessions and sets `must_change_pw`.
6. **Session cookies** are HttpOnly, Secure, SameSite=Lax, and scoped to the `chat.` host — never the apex domain. Phase 7's sandbox depends on this.
7. **User-authored HTML is untrusted code.** Served only from `pages.` origin, only inside `<iframe sandbox="allow-scripts allow-popups">`. Adding `allow-same-origin` alongside `allow-scripts` defeats the sandbox entirely — if you think you need it, you have misunderstood the requirement.
8. **Client IP is `CF-Connecting-IP`.** Rate limiters and audit logs that read the socket address see only `cloudflared`.
9. **The link unfurler runs inside the LAN.** Block private ranges and re-check after every redirect.
10. **Every privileged action writes an audit row** — issuer, target, action, timestamp. CLI actions included.

---

## Phases

Solo project: commit straight to `main`, no branches or PRs. Commit and push once a phase's acceptance criteria demonstrably pass, and do not start the next phase before then. Full detail in `docs/ROADMAP.md`.

- [x] **0 — Foundations.** Monorepo, compose stack, tunnel with both hostnames, CI, health endpoint.
- [x] **1 — Authentication.** Argon2id, sessions, CSRF, rate limiting, `requireAuth` / `requireRole`.
- [ ] **2 — Accounts.** super-admin CLI → admin invites → member claim. Change/reset password paths.
- [ ] **3 — Messaging MVP.** Channels, messages, realtime fan-out, reconnect-and-backfill. *Load-bearing.*
- [ ] **4 — Rich messages.** Threads, reactions, custom emoji, attachments, markdown, unfurls.
- [ ] **5 — DMs, presence, notifications.** Group DMs, typing, unreads, mentions, Web Push.
- [ ] **6 — Search & personalisation.** Postgres FTS, filters, pins, bookmarks, saved, drafts.
- [ ] **7 — Custom HTML pages.** Sandboxed member pages on the `pages.` origin.
- [ ] **8 — Admin & moderation.** Directory, invites, retention, audit log, takedowns.
- [ ] **8.5 — Backup & restore.** Dump and restore Postgres + file volume.
- [ ] **9 — Polish.** Mobile/PWA, shortcuts, webhooks, slash commands.

---

## Definition of done

A phase is done when all of the following hold. State them explicitly in the commit message:

1. Acceptance criteria in `docs/ROADMAP.md` for that phase pass.
2. `pnpm lint && pnpm test && pnpm e2e` are green.
3. At least one Playwright test covers the phase's main user path.
4. New security invariants have a test that fails if the invariant is removed.
5. `pnpm db:seed` still produces a usable workspace.
6. The checkbox above is ticked and `docs/ROADMAP.md` reflects any deviation.

---

## Testing

- **Unit:** pure logic — permission checks, markdown parsing, token validation.
- **Integration:** routes against a real Postgres in Docker. No mocked database.
- **E2E:** two browser contexts for anything realtime, so you actually observe fan-out.
- **Through the tunnel:** realtime tests must run against `cloudflared` at least in CI. Localhost never drops an idle socket, so localhost-only testing will hide the reconnect bugs this deployment guarantees.

Write the test that would have caught the bug, not a test that asserts what the code already does.

---

## Style

Small functions, early returns, no clever abstractions. Comments explain *why*, never *what*. Prefer deleting code to adding a flag. If a file passes ~300 lines, it is probably two files.
