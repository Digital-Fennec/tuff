import { v7 as uuidv7 } from 'uuid'
import { withActor, type Tx } from '../db.js'
import type { AuthContext } from '../auth/context.js'
import { ERRORS_FR, ERRORS_PT } from '../words.js'

/*
 * Fennec: the admin helper key (`FENNEC-DEPLOY.md`,
 * EVALS-tuff-agent-admin). The owner's token, made by the owner in a
 * session of their own, that an assistant uses to make a project, put an
 * agent on one and connect a new agent. `can()` answers it from
 * `DELEGATED_MAY` (`shared-schema/src/delegated.ts`); this file is the rest:
 * the switch, the three requests it may send, the cap, and the notice.
 */

/** The server's switch. Anything but `on` and a helper key is not found (401). */
export const helperOn = (): boolean => (process.env.TUFF_ADMIN_HELPER ?? '').trim().toLowerCase() === 'on'

/** At most this many days, and the default. */
export const HELPER_MAX_DAYS = 30
/** Uses in any 24 hours. */
export const HELPER_PER_DAY = 20

/*
 * What the key may send. Every other write is refused at the gate, before
 * any handler: a route that forgets to ask `can()` is still closed to it.
 * Reads pass, as they do for any token of the owner's.
 */
const SENDS: readonly [string, RegExp][] = [
  ['POST', /^\/api\/projects$/],
  ['POST', /^\/api\/projects\/[0-9a-f-]{36}\/members$/i],
  ['POST', /^\/api\/agents$/],
]

export function helperMaySend(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return true
  return SENDS.some(([m, p]) => m === method && p.test(path))
}

export const HELPER_REFUSED = {
  error: { code: 'forbidden', message: 'The admin helper key can only create projects, add agents to projects and connect agents.' },
} as const
export const HELPER_CAPPED = {
  error: { code: 'rate_limited', message: 'The admin helper key was used too many times today. Try again tomorrow.' },
} as const

/*
 * The refusals above and in `tokens.ts` and `projects.ts`, in the two other
 * languages every message has (`words.test.ts`). Added here, not in
 * `words.ts`, so an upstream merge never meets them.
 */
Object.assign(ERRORS_FR, {
  'The admin helper key can only create projects, add agents to projects and connect agents.':
    'La clé d’aide admin peut seulement créer des projets, ajouter des agents aux projets et connecter des agents.',
  'The admin helper key was used too many times today. Try again tomorrow.':
    'La clé d’aide admin a été utilisée trop de fois aujourd’hui. Réessayez demain.',
  'The admin helper key can only add agents to a project.': 'La clé d’aide admin peut seulement ajouter des agents à un projet.',
  'The admin helper is off on this server.': 'L’aide admin est désactivée sur ce serveur.',
  'Only the owner can make an admin helper key, signed in.': 'Seul le propriétaire, connecté, peut créer une clé d’aide admin.',
  'An admin helper key lasts 30 days at most.': 'Une clé d’aide admin dure 30 jours au plus.',
})
Object.assign(ERRORS_PT, {
  'The admin helper key can only create projects, add agents to projects and connect agents.':
    'A chave de ajudante admin só pode criar projetos, adicionar agentes a projetos e conectar agentes.',
  'The admin helper key was used too many times today. Try again tomorrow.':
    'A chave de ajudante admin foi usada vezes demais hoje. Tente amanhã.',
  'The admin helper key can only add agents to a project.': 'A chave de ajudante admin só pode adicionar agentes a um projeto.',
  'The admin helper is off on this server.': 'O ajudante admin está desligado neste servidor.',
  'Only the owner can make an admin helper key, signed in.': 'Só o dono, com sessão iniciada, pode criar uma chave de ajudante admin.',
  'An admin helper key lasts 30 days at most.': 'Uma chave de ajudante admin dura no máximo 30 dias.',
})

/**
 * One use of the key, counted and written down before the handler runs:
 * under a lock on the token, so two requests at once cannot both take the
 * last use. The row is the owner's security record (the Audit log), with
 * the token's id. False when the day's uses are spent.
 */
export async function helperUse(ctx: AuthContext, method: string, path: string): Promise<boolean> {
  const tokenId = ctx.tokenId
  if (!tokenId) return false
  return withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${`admin_helper:${tokenId}`}, 0))`
    const [n] = await tx<{ n: number }[]>`
      select count(*)::int as n from security_event
      where workspace_id = ${ctx.workspaceId} and kind = 'admin_helper_used'
        and meta->>'token_id' = ${tokenId} and at > now() - interval '24 hours'`
    if ((n?.n ?? 0) >= HELPER_PER_DAY) return false
    await tx`
      insert into security_event (id, workspace_id, actor_id, kind, meta)
      values (${uuidv7()}, ${ctx.workspaceId}, ${ctx.actorId}, 'admin_helper_used',
              ${tx.json({ token_id: tokenId, via: 'admin_helper', method, path } as never)})`
    return true
  })
}

/**
 * A request the gate refused, written to the owner's security record: the
 * key, the method, the path and the time, never the body. One row per key
 * and path a minute at most, under a lock, so a flood cannot fill the table.
 */
export async function helperRefused(ctx: AuthContext, method: string, path: string): Promise<void> {
  const tokenId = ctx.tokenId
  if (!tokenId) return
  const where = path.slice(0, 500)
  await withActor(ctx.actorId, ctx.workspaceId, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${`admin_helper_refused:${tokenId}:${where}`}, 0))`
    const [seen] = await tx<{ yes: boolean }[]>`
      select exists (select 1 from security_event
        where workspace_id = ${ctx.workspaceId} and kind = 'admin_helper_refused'
          and meta->>'token_id' = ${tokenId} and meta->>'path' = ${where}
          and at > now() - interval '1 minute') as yes`
    if (seen?.yes) return
    await tx`
      insert into security_event (id, workspace_id, actor_id, kind, meta)
      values (${uuidv7()}, ${ctx.workspaceId}, ${ctx.actorId}, 'admin_helper_refused',
              ${tx.json({ token_id: tokenId, via: 'admin_helper', method, path: where } as never)})`
  })
}

/** What `record()` adds to an activity line written through the key. */
export function helperMeta(ctx: AuthContext): Record<string, unknown> {
  return ctx.delegated && ctx.tokenId ? { token_id: ctx.tokenId, via: 'admin_helper' } : {}
}

/**
 * The owner's notice in the inbox, for each thing done through the key.
 * Written straight to the owner: `notify()` never tells whoever did the
 * thing, and here that is the owner, through the key.
 */
export async function helperNotice(tx: Tx, ctx: AuthContext, projectId: string, what: string): Promise<void> {
  if (!ctx.delegated) return
  await tx`
    select notify_many(${ctx.workspaceId}, ${[uuidv7()]}::uuid[], ${[ctx.actorId]}::uuid[],
                       ${['added']}::notify_reason[], 'project'::object_kind, ${projectId},
                       ${[`Admin helper key: ${what}`]}::text[], ${[new Date().toISOString()]}::timestamptz[],
                       ${['added']}::text[])`
}
