# Digital Fennec deploy notes (branch fennec-deploy, base: upstream tag v1.10.0)
- Host: dazzling-grove, /home/ploi/containers/tuff, domain tasks.fennec.digital (Cloudflare Access in front).
- Only change vs upstream: docker-compose.fennec.yml and this file. Images are the upstream release image ghcr.io/usetuff/tuff:<TUFF_VERSION>.
- Update: git fetch --tags, merge the new tag, set TUFF_VERSION in the env file, docker compose up -d. Take a manual DB dump first.
- UPDATE_CHECK=off (no call to api.github.com). GitHub Actions are disabled on this fork.

## Admin helper key (branch feat/admin-helper-agents-only, Fennec only)
- What: an owner-made token that can only create projects, add AGENT accounts to projects and connect agents (runner or MCP reach). Never a person, never rights, never delete/archive/share/roles/money/new keys, never MCP. Closed list in shared-schema/src/delegated.ts, hooked at the top of can().
- Switch: env TUFF_ADMIN_HELPER=on on the app container. Anything else = every helper key is 401 and none can be made. Rollback: set it off, or go back to the upstream image (its one-argument token lookup never finds a helper key, migration 514).
- Make it: Settings > Tokens > "New admin helper key" (owner only, signed in). 30 days max, revoke on the same list.
- Limits: 20 uses per key per 24 h (429 after). Every use: a security_event 'admin_helper_used' (Audit log) with the token id, activity_event meta {token_id, via:'admin_helper'}, and an inbox note to the owner.
- Needs our own image (code change): build from this branch; upstream image ignores the feature.
- Upstream merge: new files delegated.ts, adminHelper.ts (server + web), 514 migration, two tests; small hooks in permissions.ts, context.ts, routes.ts, tokens.ts, flows.ts, projects.ts, agents.ts, activity.ts, remote.ts, security.tsx, settingsScreen.tsx. If upstream ships a 514, rename ours.

