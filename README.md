# Scromble

A self-hosted Slack-equivalent for one social group of ~50 people. One workspace, one
Docker host, reached over a Cloudflare Tunnel.

Conventions live in [CLAUDE.md](./CLAUDE.md); the plan lives in [docs/ROADMAP.md](./docs/ROADMAP.md).

Phases 0-2 are complete; Phase 3 (messaging) is next.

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
| `pnpm lint` | ESLint + `tsc --noEmit` everywhere |
| `pnpm db:migrate` | apply migrations |
| `pnpm db:seed` | dev fixture data |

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

1. `cp .env.example .env` and set a real `POSTGRES_PASSWORD` and matching `DATABASE_URL`.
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
