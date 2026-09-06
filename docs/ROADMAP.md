# Scromble — Roadmap

A self-hosted, Slack-equivalent chat app for a social group.

**Audience:** Claude Code, working phase by phase.
**Deployment:** a Docker application on a single host, reached over a Cloudflare Tunnel (`cloudflared`). No inbound ports are opened.
**Scale:** one workspace, ~50 members. This is small enough to delete infrastructure, not just features — see §2.

---

## 1. Scope

### In scope (Slack feature parity, simplified)

| Area | Included |
|---|---|
| Channels | public, private, join/leave, topic + description, archive, rename |
| Messages | send, edit, delete, markdown-ish formatting, code blocks, links w/ unfurls |
| Threads | replies, reply count, "also send to channel" |
| Reactions | custom + standard emoji, reactor list |
| DMs | 1:1 and group DMs |
| Files | upload, inline image/video preview, per-message attachment |
| Presence | online/away/offline, custom status, typing indicators |
| Notifications | mentions (`@user`, `@channel`, `@here`), unread badges, per-channel mute, browser push |
| Search | messages, files, people, with channel/author/date filters |
| Personalisation | pins, bookmarks, saved items, drafts, dark mode |
| Admin | member management, channel moderation, retention |
| **Custom pages** | **per-member HTML profile page (see Phase 7)** |

### Out of scope (say no early)

Multiple workspaces · Slack Connect · SSO/SCIM · enterprise compliance export · Workflow Builder · paid billing · app directory. **Huddles/voice** are deferred to Phase 9 as optional — WebRTC is a project in itself and shouldn't block parity on text.

---

## 2. Stack

Chosen for the amount of Claude Code can reliably produce and test, not for novelty.

- **Monorepo:** pnpm workspaces — `apps/web`, `apps/api`, `packages/shared` (Zod schemas + types shared across the wire).
- **API:** Node + TypeScript, Fastify, WebSockets via Socket.IO (rooms map cleanly onto channels).
- **DB:** Postgres. Drizzle or Prisma — pick one in Phase 0 and never mix. Full-text search via `tsvector` (Phase 6); do not add Elasticsearch unless search actually becomes slow.
- **Cache/pubsub:** **none.** At ~50 members a single API process holds every socket, so presence, typing, and fan-out live in memory. Put them behind a `PresenceStore` / `EventBus` interface so Redis can be dropped in later without touching call sites.
- **Files:** local Docker volume, served by the API behind signed, expiring URLs. Keep it behind a `Storage` interface; S3/R2 becomes a config change if the volume ever gets tight.
- **Web:** React + Vite, TanStack Query, Zustand for socket-derived state, Tailwind.
- **Deploy:** Docker Compose — `api`, `web`, `postgres`, `cloudflared`. TLS and the public hostname are Cloudflare's job; nothing binds to a public port.

### Cloudflare Tunnel constraints (these shape real decisions)

- **Two hostnames, one tunnel.** `chat.example.com` → app, `pages.example.com` → user pages (Phase 7). Both are `ingress` rules in `cloudflared`'s config plus two DNS routes. Getting this right in Phase 0 saves rework in Phase 7.
- **WebSockets survive the tunnel, idle connections don't.** Send application-level heartbeats (~30s) and treat disconnect-and-backfill as the normal case, not the exception. This makes Phase 3's reconnect logic mandatory rather than nice-to-have.
- **Upload body cap.** Cloudflare's proxy limits request body size (100MB on free plans — verify against current limits). Cap uploads below it, or chunk. Note that pre-signed direct-to-storage uploads do *not* escape this, since storage is behind the same tunnel.
- **Client IPs arrive in `CF-Connecting-IP`.** Rate limiting and the audit log must read that header, not the socket peer address, or every request looks like it came from `cloudflared`.
- **Optionally** put Cloudflare Access in front as a second gate. Not assumed here — the app owns authentication.

---

## 3. Data model (core tables)

```
users            id, handle, display_name, avatar_url,
                 role(super_admin|admin|member), password_hash, must_change_pw,
                 status_text, status_emoji, timezone, created_at, deactivated_at
invites          token_hash, created_by, role_granted, expires_at,
                 consumed_at, consumed_by
reset_tokens     token_hash, user_id, issued_by, expires_at, consumed_at
channels         id, slug, name, topic, description, kind(public|private|dm|group_dm),
                 created_by, archived_at
channel_members  channel_id, user_id, role, joined_at, last_read_message_id,
                 notification_pref, muted_at
messages         id, channel_id, author_id, body, parent_id, edited_at,
                 deleted_at, created_at
attachments      id, message_id, storage_key, mime, size, width, height
reactions        message_id, user_id, emoji
emoji            name, storage_key, created_by            -- custom emoji
mentions         message_id, user_id, kind(user|channel|here)
pins / bookmarks / saved_items
user_pages       user_id, html, updated_at, published     -- Phase 7
```

Rules to hold to: messages are soft-deleted; `last_read_message_id` on the membership row is the single source of unread state; DMs are channels with `kind='dm'` so one message pipeline serves everything.

---

## 4. Phases

Each phase is one commit on `main` and ends shippable. Do not start a phase until the prior phase's acceptance criteria pass.

### Phase 0 — Foundations
Monorepo, Docker Compose (`api`, `web`, `postgres`, `cloudflared`), file volume, migrations, `CLAUDE.md` with conventions, Vitest + Playwright wired into CI, health endpoint, error/logging middleware, `CF-Connecting-IP` trust config. Define both tunnel ingress hostnames now even though `pages.` serves nothing until Phase 7.
**Done when:** `docker compose up` brings the stack up and `chat.example.com` serves the health endpoint through the tunnel; `pnpm test` and `pnpm e2e` pass on an empty suite.

> **Deviation (Phase 0).** Everything up to and including the tunnel's origin was verified:
> `docker compose up` serves `/health` through nginx on the `chat.` ingress target, the
> `pages.` ingress target 404s, `CF-Connecting-IP` survives the proxy into the API, and
> `cloudflared tunnel ingress validate` accepts the config and routes both hostnames
> correctly. The Cloudflare hop itself was **not** exercised — it needs a real account and
> DNS. Run `E2E_BASE_URL=https://chat.<domain> E2E_PAGES_BASE_URL=https://pages.<domain>
> pnpm e2e` once the tunnel is provisioned to close this out. Phase 3 requires it anyway:
> reconnect behaviour cannot be tested on localhost.

### Phase 1 — Authentication
Argon2id password hashing, session cookies (HttpOnly, Secure, SameSite=Lax), CSRF tokens, login rate limiting keyed on `CF-Connecting-IP`, `requireAuth` and `requireRole` middleware, `req.user`.
**Done when:** a user created by the Phase 2 CLI can log in, hit a role-gated route, and log out; ten bad passwords trip the limiter.

> **Notes (Phase 1).** Four things the phase needed that this section did not name:
> a `sessions` table (server-side sessions, because Phase 2 has to revoke every session
> a user holds the moment a reset token is consumed — you cannot revoke a stateless
> token); `GET /api/admin/ping`, a placeholder so the role gate is exercised end to end,
> which Phase 8 replaces with the real admin surface; `pnpm db:seed` now creating
> `dev-admin` and `dev-member` for e2e, refusing to run when `NODE_ENV=production`; and
> a minimal sign-in screen, so a Playwright test covers the phase's user path.
>
> The super-admin is refused a web session outright, as this section requires. Login is
> exempt from the CSRF check because it carries no session yet — SameSite=Lax covers the
> residual, and the token is really there for the `pages.` origin from Phase 7, which is
> same-site with `chat.` and so is not separated by SameSite at all.

### Phase 2 — Accounts: three tiers, no open signup

The chain of trust is **super-admin → admin → member**, and nothing enters the system from outside it.

**Super-admin (physical host access).** Not a web role — a CLI run against the container:
```
docker compose exec api pnpm admin:seed --handle=<h> --role=admin
docker compose exec api pnpm admin:reset --handle=<h>     # prints one-time reset URL
docker compose exec api pnpm admin:promote|demote|deactivate --handle=<h>
```
This is the bootstrap path (it creates the first admin when the DB is empty) and the permanent break-glass path. `admin:seed` prints a one-time claim URL rather than accepting a password on the command line — passwords don't belong in shell history. The super-admin role exists in the DB only so its actions are attributable in the audit log; it is never grantable through the web UI, and a session for it should not be able to log in over the web at all.

**Admin (web).** Generates single-use invite links for **members only** (random 32-byte token, stored hashed, default 7-day expiry, revocable). Can deactivate members. Can reset a **member's** password — never another admin's, never the super-admin's. Cannot create or promote admins. That last boundary is what keeps the invite tree rooted in physical access to the machine: an admin can restore a member's access, but cannot manufacture a peer.

**Member.** Claims an invite: handle + display name + password. No email address, no verification, no self-service signup. Nothing at `/signup` without a valid token — the route should 404, not render a form.

**Passwords.** Three paths, and only three:
- **Change (self-service, authenticated).** A logged-in member changes their own password by supplying the current one. Re-authentication is required even though they hold a valid session — it's what stops a borrowed unlocked laptop from becoming a permanent account takeover. On success, invalidate every *other* session for that user and keep the current one.
- **Reset by admin (web).** An admin issues a one-time reset URL for a member and hands it over through whatever channel the group already uses. Same token rules as below. Admins may not target admins or the super-admin — the API must check the *target's* role, not just the caller's.
- **Reset by super-admin (CLI).** `admin:reset --handle=<h>` works on anyone, including admins. This is the break-glass path and the only way an admin's own password gets recovered.

Reset tokens in both cases are single-use, short-lived (1 hour is plenty when delivery is face-to-face or over a side channel), and consuming one invalidates all of that user's sessions and sets `must_change_pw`, so the member immediately picks a password the issuer never saw.

**What admin reset costs you, stated plainly.** Whoever generates a reset link can also *use* it — an admin can take over any member account. There's no cryptographic fix for that; the mitigations are procedural: every reset writes an audit entry naming issuer, target, and time; the target sees a persistent in-app notice that their password was reset by *name*; and the admin tier stays small. For a 50-person social group where admins are already trusted friends, this is a fine trade for not having someone locked out while the person with the physical machine is on holiday.

There is deliberately **no** `/forgot-password` route and no email in the system at all. Recovery always runs through a human who can recognise the person asking — which is exactly the property a small social group has and a public service doesn't. That removes the entire automated account-recovery attack surface, which is where hosted chat apps usually get broken into.

**Deactivation, never deletion.** `deactivated_at` blocks login and hides the user from pickers; messages, files, and pages stay. Hard deletion would tear holes in channel history.

> **Notes (Phase 2).** How "consuming a reset invalidates all sessions and sets
> `must_change_pw`" was resolved in practice: *issuing* a reset revokes every session the
> target holds and sets the flag, and *consuming* the link sets the password, clears the
> flag and revokes sessions again before signing that browser in. Issuing has to be the
> moment the lockout bites, or a target who still remembers their old password could keep
> using the account; with the flag set, `requireAuth` refuses everything except `/me`,
> logout and change-password, so they are held at the change screen either way.
>
> Additions this section did not name: an `audit_log` table (invariant 10); a
> `super-admin` principal row created on first CLI use, whose password is 32 random bytes
> thrown away immediately, so CLI actions have something to be attributed to; admin
> actions addressed by handle rather than chosen from a directory, which keeps Phase 8's
> member directory out of scope; and the in-app notice naming the admin who reset you,
> which the section lists as one of the three mitigations for admin reset.
>
> One hardening step beyond the section: an outstanding reset link is invalidated when
> the target changes their own password, when they are deactivated, and when any sibling
> link is consumed. Otherwise a member who signs in with the password they still remember
> and changes it leaves the issuing admin an hour-long key to the account they think they
> have just taken back.
>
> `/signup` is proxied to the API by both nginx and the Vite dev server so it is a real
> 404 rather than an `index.html` that renders nothing. The claim form lives at
> `/invite/:token` and is rendered only after the server confirms the token is live;
> unknown, expired, consumed and revoked all return the same 404.
>
> Deviation: "a deactivated member cannot log in but their past messages still render
> with their name" is tested as far as Phase 2 can — login is refused, sessions are
> revoked, and the row keeps its display name. The message half needs Phase 3.

**Done when:** a fresh database has no accounts and no way to create one except the CLI; the seeded admin invites a member who claims the link; a reused or expired invite is rejected; a member changes their own password with the current one and is rejected without it; an admin resets a member's password, the member is logged out everywhere and forced to choose a new one, and the audit log names the admin; an admin attempting to reset *another admin* is refused; a deactivated member cannot log in but their past messages still render with their name.

### Phase 3 — Messaging MVP *(the load-bearing phase)*
Channel CRUD, join/leave, message send/edit/delete, in-process WebSocket fan-out behind the `EventBus` interface, heartbeats, optimistic send with client-generated idempotency key, cursor pagination on scrollback, reconnect-and-backfill.
**Done when:** two browsers in the same channel see each other's messages in under a second; a client whose socket is dropped mid-conversation reconnects with no gaps and no duplicates. Test this against the tunnel, not just localhost — localhost never drops idle sockets.

> **Notes (Phase 3).** The ordering design is the whole phase, so it is written down here.
>
> Every channel owns a counter column, `channels.seq_counter`, and every write bumps it
> with an `UPDATE ... RETURNING` inside its own transaction. That takes the channel row
> lock, so writers to one channel queue: the order numbers are handed out in is the order
> they commit in, and a reader can never see number N+1 while N is still invisible. A
> `bigserial` gives neither property — sequences hand out numbers before commit and do
> not roll back — and either failure makes a cursor-following client skip a message and
> never learn it did.
>
> Each message carries two numbers from that one counter. `seq` is its position, set once
> and never touched, used for ordering and scrollback. `rev` is its last-changed stamp,
> re-allocated on every edit and delete, so `WHERE rev > cursor` answers "everything that
> has happened since" — new messages, edits and deletions together. That single query is
> the whole of reconnect-and-backfill, and it is the REST twin of all three message
> socket events. Because the counter is dense, the client can detect a gap exactly
> (`rev === cursor + 1`) instead of guessing from timing, and it backfills when that test
> fails rather than hoping.
>
> Additions this section did not name: adding a member to a private channel by handle
> (without it a private channel is a room of one, and there is no invite flow for
> channels); archive as the only delete a channel has, since history has to survive;
> workspace admins allowed to administer a channel, so one whose owner has left is not
> stranded; and a periodic re-check of every live socket's session, because a socket
> authenticated once at connect would otherwise keep streaming after an admin reset
> revoked it, quietly undoing Phase 2's guarantee. The socket handshake also checks
> `Origin` — from Phase 7 the `pages.` host is *same-site* with `chat.`, so SameSite stops
> separating them, and a WebSocket handshake is not a CORS request.
>
> `channel_members.last_read_message_id` exists from the start but nothing reads it yet;
> Phase 5 does. It is in the table from the moment the table exists so that nothing is
> ever tempted to answer unread with a counter column.
>
> **Two things the tunnel taught us that localhost could not.**
>
> First, Cloudflare owns `CF-Connecting-IP` and refuses any request that already carries
> one — `error code: 1000`, before the app is ever reached. The Phase 1 and 2 specs give
> each test its own client address by setting that header, which is fine against a bare
> local stack and impossible through a real edge. Those specs therefore keep their
> coverage on the local stack; `e2e/messaging.spec.ts` sets no such header and is the spec
> that runs through the tunnel. Anything testing rate limiting has to stay local.
>
> Second, on loopback nothing tears an established socket down, so a client only learns
> it is alone when the heartbeat goes unanswered — about 45s. Through the tunnel the same
> test reconnects in seconds, because the drop is real. The localhost run is not a weaker
> version of the tunnel run; it is exercising a different path.
>
> `scripts/e2e-tunnel.sh` provisions a Cloudflare *quick tunnel* (no account, no DNS
> record, same edge) and runs the realtime spec through it; CI does the same. It resolves
> the tunnel's hostname against a public resolver and pins it for curl and the browser,
> because plenty of networks — including the one this was written on — do not resolve
> `*.trycloudflare.com` at all. Point `E2E_BASE_URL` at a provisioned `chat.` host instead
> once there is one; the spec is identical either way.
>
> This also closes Phase 0's outstanding deviation: the Cloudflare hop itself is now
> exercised, including WebSocket upgrade, fan-out and reconnect.

### Phase 4 — Rich messages
Threads, reactions, custom emoji upload, file attachments (signed URLs, size cap set below the Cloudflare body limit) with image/video preview, markdown rendering (bold/italic/strike/code/blockquote/lists/links), link unfurling with an SSRF-safe fetcher.
**Done when:** a threaded reply with an image attachment and three reactions renders correctly for a second user in real time.

> **Notes (Phase 4).** The whole phase rides on one observation: a reaction, a reply, an
> attachment and a link preview do not change a message's own columns — they change what
> that message *renders as*. So every one of them re-stamps `rev`, and Phase 3's
> `WHERE rev > cursor` carries the lot. Phase 4 added no delivery mechanism at all, and
> there is still exactly one way for a client to learn that anything about a message
> changed. `touchMessage` is that primitive, and it is about ten lines.
>
> Consequences worth naming. Reply counts are counted from the rows, never stored — the
> same reasoning that keeps unread state on one column. The reactor list travels inside
> the message rather than behind a second request, because for fifty people it fits and
> it then survives a cold load. And `mine` is *not* on the wire: a message event is
> broadcast to a whole channel, so every field in it has to mean the same thing to
> everyone, and "did you react" does not — each client answers that from the reactor list
> it already has.
>
> Threads are one level deep. A reply takes a `seq` in the channel like anything else and
> travels in the backfill unconditionally, but the channel's own view filters it out
> unless the author ticked "also send to channel"; the thread panel is a filter over the
> same store rather than a second copy of it.
>
> **Untrusted bytes on the app's own origin.** Attachments are served from `chat.`, so
> an uploader who could choose the `Content-Type` could choose to run script there — the
> very thing Phase 7 goes to such lengths to prevent for member pages. The declared type
> is therefore ignored: the real one is sniffed from the magic bytes, anything
> unrecognised becomes `application/octet-stream` with `Content-Disposition: attachment`,
> and every file response carries `nosniff` and a `default-src 'none'; sandbox` CSP.
>
> URLs are signed and expiring rather than sitting behind `requireAuth`, and Phase 7 is
> why: an iframe with no `allow-same-origin` has no cookies, so an authenticated route
> would be unreachable from the only place that must embed these. Custom emoji are the
> exception — unsigned, because they are workspace decoration drawn on every message and
> an expiring URL would leave an hour-old tab full of broken images.
>
> **The unfurler** blocks non-public addresses by resolved IP rather than by hostname,
> validates *every* address a name resolves to, and hands those same addresses to the
> connection — so there is no window between the check and the connect for a rebind to
> land in. Redirects are followed by hand, one hop at a time, each re-validated; an
> automatic follower checks the URL you gave it and nothing after it, which makes one
> redirect the entire exploit. IPv4-mapped IPv6 (`::ffff:127.0.0.1`) is unwrapped and
> checked as IPv4, which is the bypass a prefix-only denylist waves through.
>
> Unfurling happens *after* the send, never during it, so a slow site cannot make the
> chat feel slow. It is fire-and-forget rather than a queue, per the roadmap's standing
> instruction not to add infrastructure for fifty people; the cost is a lost preview if
> the process restarts mid-fetch.
>
> **Markdown is parsed to a tree and rendered as React elements** — there is no HTML
> string anywhere, so there is nothing to sanitise and injection is structurally
> impossible rather than defended against. Link schemes are an allowlist, so
> `[click](javascript:…)` renders as the text it is.
>
> Deviations: the roadmap's `emoji` table is `custom_emoji`, since `emoji.name` sitting
> next to `reactions.emoji` read as the same thing twice. One unfurl per message, for the
> first link. Uploads are buffered rather than streamed — 25MB × fifty people is a
> tolerable worst case, and it is what lets the magic-byte check and the dimension read
> happen before anything is written.
>
> Two things only the tunnel showed. `/files` and `/emoji` were missing from both the
> Vite dev proxy and the nginx config, so every image silently resolved to `index.html`;
> and an `<img>` is laid out before its bytes arrive, so an assertion on `naturalWidth`
> that passes on loopback races over a real network.

### Phase 5 — DMs, presence, notifications
1:1 and group DMs, in-memory presence and typing with TTL, unread counts and mention badges, `@user`/`@channel`/`@here` parsing and highlighting, per-channel mute, Web Push, custom status.
**Done when:** an `@mention` in a muted channel still produces a badge and a push; a killed tab goes offline within the TTL window.

> **Notes (Phase 5).** Four decisions carried this phase.
>
> **A DM is identified by who is in it.** `channels.dm_key` holds the member ids, sorted
> and joined, with a unique index — so opening a conversation with the same people twice
> lands in the same place, and two clients racing to open it get one conversation rather
> than two each holding half the history. Membership is therefore fixed at creation:
> adding somebody starts a new conversation, as it does in Slack, because changing the
> member set would change the thing that identifies it. That also means none of the usual
> channel verbs apply — you cannot join, leave, rename, archive or add to a DM — and
> `join` refuses outright rather than answering 200 to a no-op.
>
> **Unread is derived, never stored.** Both counts are subqueries over
> `last_read_message_id`, which CLAUDE.md names as the single source of truth. A counter
> column would be faster and would eventually be wrong: every path that writes a message
> would have to remember to bump it, and the one that forgets produces a badge nobody can
> clear. Both counts cover the channel view only — top-level messages and echoed replies —
> because the cursor marks a position in the *channel*, so counting what it cannot advance
> past would make a badge that can never be cleared. A reply living only inside a thread
> does not badge its channel; Phase 6's threads view is where that belongs.
>
> **Nothing viewer-specific goes on a broadcast.** `unread.changed` carries a channel id
> and no numbers, because the numbers differ per person; the client refetches. The same
> reasoning removed `mine` from a reaction back in Phase 4 and keeps mention highlighting
> a client-side decision — the same message shows a plain mention of somebody else and a
> marked one of you, from one payload.
>
> **Mute means "I am not reading this room", not "do not contact me".** The rule lives in
> one pure function (`notifications/decide.ts`) so it can be asserted without a database,
> a socket or a push service: mute silences `message` and nothing else, a mention or a DM
> gets through, and a mention pushes even to somebody watching. `@here` resolves against
> who is online at the moment of sending, which is why presence is an input to that
> decision rather than something looked up later.
>
> Presence lives in memory behind `PresenceStore`, as §2 says it should — it is not a
> cache of anything durable, and presence that outlived the process would be a lie the
> moment it restarted. Going offline has two paths: a tab that closes cleanly is dropped
> at once, and a connection that stops without saying so waits for the socket heartbeat to
> go unanswered (~45s, the same bound Phase 3 documented). Both are inside the TTL window;
> which one a browser gives you is not ours to choose, and the e2e allows for the slower.
>
> Additions this section did not name: `mentions` are stored rather than re-parsed on read,
> because a mention is a fact about the moment it was written — `@here` meant whoever was
> online then, and re-parsing an old message would quietly change who it had notified; an
> edit recomputes them, so adding a name notifies and removing one stops counting.
> `GET /api/directory` exists because presence, mention highlighting and starting a DM all
> need to name people. And `BackgroundTasks` now tracks the work that outlives a request
> (unfurls, pushes) so a shutdown drains it instead of killing a half-written row — which
> also made the notification tests deterministic without reaching past the route.
>
> Deviations: the roadmap's `channel_members.notification_pref` is absent. `muted_at`
> already answers the only question this phase asks, and two columns describing one
> preference is the same drift problem that keeps unread state on one column. The web-push
> *delivery* is asserted against a recording sender rather than in a browser: a browser can
> only receive a real push from a real push service, so there is nothing for Playwright to
> observe — the e2e asserts the badge, and the integration test asserts the same decision
> that produces the push.
>
> One thing the tunnel showed: Phase 5 made every page load do more (directory, presence,
> a read cursor), and a quick tunnel is a single connection to Cloudflare. The tunnel run
> now uses fewer workers and stretches the timeouts that are about *what* the app does,
> while the ones that are about *how fast* — sub-second fan-out, the idle-socket window —
> keep their own numbers, since those are the reason for running there at all.

### Phase 6 — Search & personalisation
Postgres FTS across messages and file names, filters (`in:`, `from:`, `before:`, `after:`), pins, bookmarks, saved items, per-channel drafts.
**Done when:** search over ~100k seeded messages returns in under 300ms with filters applied.

### Phase 7 — Custom HTML member pages
Each member authors an HTML page at `/@handle`, editable in-app with a live preview and a publish toggle.

**Security is the whole phase — treat it as untrusted third-party code.**
- Serve published pages from the **second tunnel hostname** (`pages.example.com`, ingress rule from Phase 0), never from the app origin. Session cookies are scoped to `chat.` and must not be set on the apex domain, or the separate origin buys nothing.
- Embed via `<iframe sandbox="allow-scripts allow-popups">` — **`allow-same-origin` is omitted deliberately**; combining it with `allow-scripts` defeats the sandbox entirely.
- CSP on the page origin: no framing by third parties, images/media restricted to the app's own storage, no `form-action`.
- Size cap (~256KB), rate-limited saves, strip `<base>`, and store raw HTML — sanitise on render, not on save, so the author's source is never silently mangled.
- Pages are unauthenticated-visible only if the workspace is public; default to members-only.

**Done when:** a page containing `<script>` that attempts `parent.document` or a cookie read is provably unable to reach the parent frame or any session cookie, verified by an e2e test.

### Phase 8 — Admin & moderation
Member directory, invite management (list, revoke, see who claimed what), channel archive/delete, message retention policy, workspace-wide announcement, admin takedown of a user page, and an audit log covering every account action — CLI actions included, attributed to `super_admin`.
**Done when:** an admin can archive a channel and set a 90-day retention that a scheduled job actually enforces; a CLI-issued reset appears in the web audit log.

### Phase 8.5 — Backup and restore
One command that dumps Postgres plus the file volume, and one that restores them into a clean stack. On a self-hosted box with no managed database, an untested restore is the single most likely way to lose the group's history.
**Done when:** a restore into an empty stack reproduces messages, files, and user pages.

### Phase 9 — Polish and optional extras
Mobile-responsive layout and PWA install, keyboard shortcuts (`Cmd-K` quick switcher especially), incoming webhooks, slash commands, scheduled messages, i18n scaffolding. **Optional:** huddles via WebRTC — only after everything above is stable.

---

## 5. Working agreement for Claude Code

- Vertical slices: migration → API route → socket event → client hook → UI → test, in that order, per feature.
- Types flow from `packages/shared`; the client never redeclares a server type.
- Every WebSocket event needs a matching REST route for cold load. The socket is an accelerator, not the only path to data.
- Every phase adds e2e tests before the phase is called done.
- Seed data grows with the project — by Phase 6 the seed script should produce enough volume to make performance regressions visible.

---

## 6. Risks

| Risk | Mitigation |
|---|---|
| User-authored HTML → XSS/session theft | Separate origin + sandbox without `allow-same-origin` (Phase 7) |
| Realtime state drift after reconnect | Idempotency keys + backfill-by-cursor, tested in Phase 3 |
| Unread counts diverging from reality | Single source of truth (`last_read_message_id`), never a separate counter |
| Scope creep into enterprise features | The out-of-scope list above is a contract |
| Link unfurler used for SSRF | Blocklist private ranges, follow no redirects to internal IPs, timeout + size cap. Note the unfurler runs *inside* your LAN — it can reach the host's other services |
| Lost super-admin access → locked-out workspace | Physical host access is itself the recovery path; document the CLI commands in `README`, and confirm at least two people can reach the machine |
| Super-admin unavailable → member locked out | Solved by admin-issued resets; the CLI remains the only recovery path for a locked-out *admin*, so keep at least two people able to reach the host |
| Admin resets a member's password to read their DMs | Unavoidable by design; audit-logged, and the target is shown who reset them. Keep the admin tier small |
| Tunnel idle-timeout mistaken for a working app | Exercise reconnect through `cloudflared` in Phase 3 e2e, never only on localhost |
| Sessions leaking to the user-page origin | Cookies scoped to the `chat.` host only; asserted in the Phase 7 e2e test |
