# Scromble

A self-hosted Slack-equivalent for one social group of ~50 people. One workspace, one
Docker host, reached over a Cloudflare Tunnel.

Conventions live in [CLAUDE.md](./CLAUDE.md); the plan lives in [docs/ROADMAP.md](./docs/ROADMAP.md).

Phases 0-5 are complete; Phase 6 (search and personalisation) is next.

## Local development

Requires Node 20.19+ and pnpm 10 (`corepack enable && corepack prepare pnpm@10.15.1 --activate`).

```bash
pnpm install
docker run -d --name scromble-pg -p 5432:5432 \
  -e POSTGRES_USER=scromble -e POSTGRES_PASSWORD=scromble -e POSTGRES_DB=scromble \
  postgres:16-alpine
export DATABASE_URL=postgres://scromble:scromble@localhost:5432/scromble
pnpm db:migrate
pnpm db:seed        # dev-admin / dev-admin-pw, dev-member / dev-member-pw
pnpm dev            # api on :3000, pages origin on :3001, web on :5173
```

`pnpm db:seed` refuses to run with `NODE_ENV=production`. Real accounts only ever come
from the Phase 2 CLI and admin invites.

| Command | Does |
|---|---|
| `pnpm dev` | api + web in watch mode |
| `pnpm test` | Vitest across all packages |
| `pnpm e2e` | Playwright against the local stack, or `E2E_BASE_URL` if set |
| `./scripts/e2e-tunnel.sh` | the realtime spec through a real Cloudflare tunnel |
| `pnpm lint` | ESLint + `tsc --noEmit` everywhere |
| `pnpm db:migrate` | apply migrations |
| `pnpm db:seed` | dev fixture data |

## Messaging

Channels are public or private. Public ones are readable by everyone and joined at will;
private ones are invisible from outside, and someone already inside adds you by handle.
Posting takes membership either way, so "who is in this room" stays a real answer.
Channels are archived, never deleted — archiving closes a channel for writing and leaves
every message in it readable.

Messages are soft-deleted, edited in place, and sent optimistically against a
client-generated idempotency key, so a send retried after a dropped socket comes back as
the same message rather than a second one.

### How a client never misses a message

Each channel owns a counter, and every write draws the next number from it inside its own
transaction — which holds the channel row, so numbers come out in the order they commit
in. Each message carries two of them: `seq`, its position, fixed at insert; and `rev`, its
last-changed stamp, re-drawn on every edit and delete.

That makes catching up one question. `GET /api/channels/:ref/changes?since=<rev>` returns
every message created, edited or deleted above that point, and it is the REST twin of all
three message socket events — the client feeds both into the same upsert-by-id. Because
the counter is dense, a client can tell a gap from a lull exactly, and asks for the
difference instead of hoping.

The socket is only an accelerator. Every event it delivers has a REST route behind it, so
a cold load — or a session whose socket never connects at all — renders the same
workspace, just slower.

### Rich messages

Threads are one level deep: a reply hangs off a top-level message and stays out of the
channel unless its author ticks "also send to channel". Reactions carry the reactor list,
not just a count, so hovering one tells you who without another request. Attachments are
uploaded before the message that carries them, capped at 25MB, and previewed inline when
they are really images or video. Markdown covers bold, italic, strike, code, code blocks,
blockquotes, lists and links.

None of that needed a delivery mechanism of its own. A reaction, a reply, an attachment
and a link preview all change how a message *renders*, so each re-stamps its `rev` — and
the backfill query from Phase 3 carries every one of them. There is still exactly one way
for a client to learn that anything about a message changed.

Two things follow from serving user-uploaded bytes on the app's own origin. The declared
content type is ignored — the real one is read from the file's magic bytes, and anything
unrecognised is handed over as a download rather than rendered — and attachment URLs are
signed and expiring rather than authenticated, because Phase 7's sandboxed iframe has no
cookies to authenticate with. Markdown is parsed to a tree and rendered as React
elements, so there is no HTML string to sanitise.

### Direct messages

A DM is a channel with `kind='dm'`, so everything else — message ordering, backfill,
threads, reactions, attachments — works in one unchanged. What is particular to a DM is its
identity: it is named by who is in it, and `channels.dm_key` holds exactly that, sorted,
with a unique index. Opening a conversation with the same people twice therefore lands in
the same place, even when two clients race to open it.

That also means its membership is fixed. Adding somebody starts a new conversation rather
than rewriting an existing one, so nobody is ever dropped into the middle of a history they
could not see — and there is nothing to join, leave, rename or archive.

### Presence, typing and unread

Presence lives in memory. For fifty people one process holds every socket, so this is
genuinely where the answer is rather than a cache of something durable — presence that
outlived a restart would be a lie. Closing a tab drops you at once; a connection that stops
without saying so is noticed when the socket heartbeat goes unanswered.

Unread counts are derived from `channel_members.last_read_message_id` and nothing else.
There is no counter column, deliberately: every path that writes a message would have to
remember to bump it, and the one that forgets produces a badge nobody can clear. Counting
is always the truth.

### Mentions, mute and notifications

`@handle`, `@channel` and `@here` are parsed at send time and stored, because a mention is a
fact about the moment it was written — `@here` meant whoever was online then. The pattern
lives in `packages/shared`, so what the client highlights is exactly what the server
recorded as a notification.

Muting a channel means "I am not reading this room", not "do not contact me". It silences
ordinary messages; a mention or a DM still badges and still pushes. Web Push is optional —
without VAPID keys it is simply off, and everything else works.

### The link unfurler

It runs inside your LAN, so it treats every link as an instruction to fetch something on
the author's behalf from a position they do not have. Non-public addresses are blocked by
resolved IP rather than by hostname; every address a name resolves to is checked, and
those same addresses are handed to the connection so there is no gap for a DNS rebind.
Redirects are followed one hop at a time and re-validated at each — an automatic follower
would check only the URL you gave it, which makes one redirect the whole exploit. There is
a timeout, a response size cap, and a limit on hops.

Unfurling happens after the send, so a slow site never makes the chat feel slow. The
preview arrives moments later as an ordinary message update.

### Testing it through the tunnel

Localhost never drops an idle socket, so a localhost-only pass proves nothing about
reconnect behaviour. `./scripts/e2e-tunnel.sh` puts the dev stack behind a Cloudflare
*quick tunnel* — no account, no DNS record, the same edge the real hostname uses — and
runs the realtime specs through it. CI runs the same job. Phase 4's spec is in there too:
the upload cap exists to sit under Cloudflare's request body limit, and only a real edge
shows whether it does.

Two things only the tunnel shows. Cloudflare owns `CF-Connecting-IP` and rejects any
request that already carries one, so the Phase 1 and 2 specs — which give each test its
own address that way — can only run against the local stack. And on loopback nothing
tears an established socket down, so a client takes about 45 seconds to notice it is
alone, where through the edge it notices at once.

## Accounts

Nothing enters the system from outside the chain **super-admin → admin → member**. There
is no signup, no email, and no forgot-password route: recovery always runs through a
human who can recognise the person asking.

### The super-admin CLI

Run on the host that holds the database. It is both the bootstrap path and the permanent
break-glass path — the only way an admin is created, and the only way a locked-out
admin's password is recovered.

```bash
docker compose exec api pnpm admin:seed --handle=<h> --role=admin   # first admin
docker compose exec api pnpm admin:reset --handle=<h>               # works on anyone
docker compose exec api pnpm admin:promote --handle=<h>
docker compose exec api pnpm admin:demote --handle=<h>
docker compose exec api pnpm admin:deactivate --handle=<h>
```

`seed` and `reset` print a one-time link instead of taking a password — hand it over face
to face or on whatever channel the group already uses. Passwords are never arguments;
they would sit in the shell history of a machine several people can reach.

Set `APP_BASE_URL` before using these, or the printed links point at the wrong host.

### What an admin can do

Invite members (single-use link, 7-day expiry, revocable), reset a **member's** password,
and deactivate a member. Not another admin, and not the super-admin — the API checks the
target's role, not just the caller's. There is no web route that creates or promotes an
admin, which is what keeps the invite tree rooted in physical access to the machine.

Whoever issues a reset link can also use it. That is unavoidable and deliberate: every
reset writes an audit row naming issuer and target, and the target is shown in-app who
reset them and when. The window does close, though — an outstanding link dies as soon as
the target sets their own password, or is deactivated.

### Deactivation, never deletion

`deactivated_at` blocks login and revokes every session. The account, its display name,
and everything it ever posted stay put.

## Deploying

One host, one `docker compose up`. Nothing binds a public port — the tunnel is the only
way in, which is what lets the API trust `CF-Connecting-IP`.

1. `cp .env.example .env`, set a real `POSTGRES_PASSWORD` and matching `DATABASE_URL`, and
   set `APP_SECRET` to 32+ random bytes (`openssl rand -hex 32`). The API refuses to
   start in production without it — attachment URLs are signed with it, and a value that
   changed on every restart would invalidate every link already on someone's screen.
   For push notifications, also set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` from
   `pnpm --filter @scromble/api exec web-push generate-vapid-keys`. Leaving them empty
   turns push off and leaves badges and mentions working.
2. Create the tunnel and both DNS routes on the host:
   ```bash
   cloudflared tunnel create scromble
   cloudflared tunnel route dns scromble chat.example.com
   cloudflared tunnel route dns scromble pages.example.com
   ```
3. Put the credentials JSON at `infra/cloudflared/credentials.json` (gitignored).
4. Edit the three lines marked `EDIT` in `infra/cloudflared/config.yml`.
5. `docker compose up -d --build`

Then `curl https://chat.example.com/health` returns `{"status":"ok",...}` and
`curl -o /dev/null -w '%{http_code}' https://pages.example.com/` returns `404`.

To exercise the e2e suite against the real tunnel:

```bash
E2E_BASE_URL=https://chat.example.com E2E_PAGES_BASE_URL=https://pages.example.com pnpm e2e
```

### The two hostnames

`chat.` serves the app. `pages.` serves per-member HTML from Phase 7 and 404s until then.
They are separate origins on purpose: session cookies are scoped to the `chat.` host, so
untrusted member HTML can never read them. Both routes exist from Phase 0 so that
boundary is real before anything depends on it.
