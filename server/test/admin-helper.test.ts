import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { app } from '../src/http/routes.js'
import { closeRealtime } from '../src/realtime.js'
import { hashToken } from '../src/auth/crypto.js'
import { HELPER_PER_DAY } from '../src/http/adminHelper.js'
import { addPerson, bearerFor, closeDb, makeOwner, makeProject, uuidv7 } from './helpers.js'

/*
 * Fennec: the admin helper key, line by line against
 * EVALS-tuff-agent-admin (Part A 1-5, Part B, decision A1: agents only).
 */
const owner = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
after(async () => {
  delete process.env.TUFF_ADMIN_HELPER
  await owner.end()
  await closeRealtime()
  await closeDb()
})
beforeEach(() => {
  process.env.TUFF_ADMIN_HELPER = 'on'
})

async function send(method: string, path: string, token: string | null, body?: unknown) {
  const r = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> }
}

async function setUp(name: string) {
  const boss = await makeOwner()
  const project = await makeProject(boss.ctx, boss.workspaceId, name)
  const made = await send('POST', '/api/tokens', boss.token, { name: 'Ayla helper', delegated: true })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const helper = made.body.token as string
  const [row] = await owner<{ id: string; delegated: boolean; days: number }[]>`
    select id, delegated, extract(epoch from (expires_at - created_at)) / 86400 as days
    from api_token where token_hash = ${hashToken(helper)}`
  return { boss, project, helper, helperId: row!.id, row: row! }
}

/** A connected agent, through the helper key, on `project`. */
async function connect(helper: string, project: string, name = 'Builder') {
  const r = await send('POST', '/api/agents', helper, { name, project_ids: [project], reach: 'runner' })
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body.agent_id as string
}

test('line 1: the helper key makes a project, connects an agent and adds it to a project, no click', async () => {
  const { boss, helper } = await setUp('Allows')
  const p = await send('POST', '/api/projects', helper, { name: 'Made by Ayla' })
  assert.equal(p.status, 201, JSON.stringify(p.body))
  const projectId = p.body.id as string
  const [proj] = await owner`select id from project where id = ${projectId} and workspace_id = ${boss.workspaceId}`
  assert.ok(proj, 'the project row exists')

  const agentId = await connect(helper, projectId)
  const [agent] = await owner<{ created_by: string }[]>`select created_by from agent where actor_id = ${agentId}`
  assert.equal(agent?.created_by, boss.ctx.actorId, 'connected by the owner')

  const second = (await send('POST', '/api/projects', helper, { name: 'Second' })).body.id as string
  const added = await send('POST', `/api/projects/${second}/members`, helper, { actor_id: agentId })
  assert.equal(added.status, 200, JSON.stringify(added.body))
  const [pm] = await owner<{ rights: string[] }[]>`
    select rights from project_member where project_id = ${second} and actor_id = ${agentId} and deleted_at is null`
  assert.ok(pm, 'the project_member row exists')
  assert.ok(!pm!.rights.includes('manage'), 'never a lead')
})

test('A1 agents only: a human account through member.add is refused, an agent account is let in', async () => {
  const { boss, project, helper } = await setUp('AgentsOnly')
  const other = await makeProject(boss.ctx, boss.workspaceId, 'Other')
  const human = await addPerson(boss.ctx, boss.workspaceId, 'member', [project])
  for (const actor of [human.actorId, boss.ctx.actorId]) {
    const r = await send('POST', `/api/projects/${other}/members`, helper, { actor_id: actor })
    assert.equal(r.status, 403, `a person (${actor === boss.ctx.actorId ? 'owner' : 'member'}) is refused`)
  }
  const none = await owner`select 1 from project_member where project_id = ${other} and actor_id = ${human.actorId}`
  assert.equal(none.length, 0, 'no row for the person')
  const agentId = await connect(helper, project)
  assert.equal((await send('POST', `/api/projects/${other}/members`, helper, { actor_id: agentId })).status, 200)
})

test('line 2: everything else is refused, and nothing changes', async () => {
  const { boss, project, helper } = await setUp('Refuses')
  const agentId = await connect(helper, project)
  const member = await addPerson(boss.ctx, boss.workspaceId, 'member', [project])
  const other = await makeProject(boss.ctx, boss.workspaceId, 'Other')
  const refused: [string, string, unknown?][] = [
    /* A lead, or any right chosen. */
    ['POST', `/api/projects/${other}/members`, { actor_id: agentId, rights: ['manage'] }],
    ['POST', `/api/projects/${other}/members`, { actor_id: agentId, rights: [] }],
    /* Remove people, change rights or roles. */
    ['DELETE', `/api/projects/${project}/members/${member.actorId}`],
    ['PATCH', `/api/projects/${project}/members/${member.actorId}`, { rights: ['manage'] }],
    ['PATCH', `/api/people/${member.actorId}`, { role: 'owner' }],
    /* Delete, archive, share, change the project. */
    ['DELETE', `/api/projects/${project}`],
    ['POST', `/api/projects/${project}/archive`],
    ['DELETE', `/api/projects/${project}/forever`],
    ['PATCH', `/api/projects/${project}`, { name: 'Renamed' }],
    ['POST', `/api/projects/${project}/share`, {}],
    /* New keys, and the key itself. */
    ['POST', '/api/tokens', { name: 'Another' }],
    ['POST', '/api/tokens', { name: 'Another helper', delegated: true }],
    /* An agent managed, removed; an agent that sends work to an address. */
    ['PATCH', `/api/agents/${agentId}`, { name: 'Renamed' }],
    ['DELETE', `/api/agents/${agentId}`],
    ['POST', '/api/agents', { name: 'Hook', project_ids: [project], reach: 'webhook', url: 'https://93.184.215.14/x' }],
    ['POST', '/api/agents', { name: 'Mcp', project_ids: [project], reach: 'mcp' }],
    /* Money, the workspace. */
    ['PATCH', '/api/workspace', { name: 'Taken' }],
    ['POST', '/api/workspace/billing/checkout', {}],
    /* Ordinary writes too: the gate is a closed list. */
    ['POST', `/api/projects/${project}/tasks`, { title: 'Planted' }],
  ]
  for (const [method, path, body] of refused) {
    const r = await send(method, path, helper, body)
    /* `mcp` reach is one of the two allowed ones: everything else is a 403 at the gate or the handler. */
    if (path === '/api/agents' && (body as { reach: string }).reach === 'mcp') {
      assert.equal(r.status, 201, 'an MCP agent is a connect, allowed')
      continue
    }
    assert.equal(r.status, 403, `${method} ${path} ${JSON.stringify(body ?? null)} -> ${r.status} ${JSON.stringify(r.body)}`)
  }
  /* Nor MCP at all. */
  const mcp = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${helper}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  assert.equal(mcp.status, 401, 'the helper key is not an MCP connection')

  /* Nothing changed. */
  const [p] = await owner<{ name: string; archived_at: Date | null; deleted_at: Date | null }[]>`
    select name, archived_at, deleted_at from project where id = ${project}`
  assert.equal(p?.name, 'Refuses')
  assert.equal(p?.archived_at, null)
  assert.equal(p?.deleted_at, null)
  const [m] = await owner<{ rights: string[] }[]>`
    select rights from project_member where project_id = ${project} and actor_id = ${member.actorId} and deleted_at is null`
  assert.ok(m && !m.rights.includes('manage'))
  const [role] = await owner<{ role: string }[]>`select role from membership where actor_id = ${member.actorId}`
  assert.equal(role?.role, 'member')
  const inOther = await owner`select 1 from project_member where project_id = ${other} and actor_id = ${agentId}`
  assert.equal(inOther.length, 0, 'no agent added with rights')
  const [g] = await owner<{ name: string; deleted_at: Date | null }[]>`
    select a.name, g.deleted_at from agent g join actor a on a.id = g.actor_id where g.actor_id = ${agentId}`
  assert.equal(g?.name, 'Builder')
  assert.equal(g?.deleted_at, null)
  const keys = await owner`select 1 from api_token where actor_id = ${boss.ctx.actorId} and revoked_at is null`
  assert.equal(keys.length, 1, 'the helper key made no key')
  const planted = await owner`select 1 from task where project_id = ${project} and title = 'Planted'`
  assert.equal(planted.length, 0)
})

test('line 3: only the owner, signed in, makes the key; 30 days at most; one click revokes it', async () => {
  const { boss, project, helper, helperId, row } = await setUp('InPerson')
  assert.equal(row.delegated, true)
  assert.ok(row.days <= 30.01 && row.days >= 29.99, `30 days by default, got ${row.days}`)
  /* Through a token of the owner's own: refused. */
  const plain = (await send('POST', '/api/tokens', boss.token, { name: 'Plain' })).body.token as string
  assert.equal((await send('POST', '/api/tokens', plain, { name: 'H', delegated: true })).status, 403)
  /* As a member, signed in: refused. */
  const member = await addPerson(boss.ctx, boss.workspaceId, 'member', [project])
  const memberT = await bearerFor(member.actorId, boss.workspaceId)
  assert.equal((await send('POST', '/api/tokens', memberT, { name: 'H', delegated: true })).status, 403)
  /* 31 days: refused; narrowed or read-only: refused; 30: made. */
  assert.equal((await send('POST', '/api/tokens', boss.token, { name: 'H', delegated: true, ttl_days: 31 })).status, 400)
  assert.equal((await send('POST', '/api/tokens', boss.token, { name: 'H', delegated: true, project_ids: [project] })).status, 400)
  assert.equal((await send('POST', '/api/tokens', boss.token, { name: 'H', delegated: true, read_only: true })).status, 400)
  assert.equal((await send('POST', '/api/tokens', boss.token, { name: 'H', delegated: true, ttl_days: 30 })).status, 201)
  /* The database holds the 30 days too. */
  await assert.rejects(
    owner`insert into api_token (id, workspace_id, actor_id, name, project_ids, token_hash, expires_at, delegated)
          values (${uuidv7()}, ${boss.workspaceId}, ${boss.ctx.actorId}, 'long', '{}', ${`probe-${uuidv7()}`}, now() + interval '40 days', true)`,
  )
  /* Listed as one on the screen. */
  const list = (await send('GET', '/api/tokens', boss.token)).body.tokens as { id: string; delegated: boolean }[]
  assert.equal(list.find((t) => t.id === helperId)?.delegated, true)
  /* Revoked from the screen: the next call is a 401. */
  assert.equal((await send('GET', '/api/projects', helper)).status, 200)
  assert.equal((await send('POST', `/api/tokens/${helperId}/revoke`, boss.token)).status, 200)
  assert.equal((await send('POST', '/api/projects', helper, { name: 'After' })).status, 401)
  assert.equal((await send('GET', '/api/projects', helper)).status, 401)
})

test('line 4: every use leaves a log line with the key id, and the owner gets a notice', async () => {
  const { boss, helper, helperId } = await setUp('Audit')
  const projectId = (await send('POST', '/api/projects', helper, { name: 'Logged' })).body.id as string
  const agentId = await connect(helper, projectId)
  const second = (await send('POST', '/api/projects', helper, { name: 'Logged 2' })).body.id as string
  assert.equal((await send('POST', `/api/projects/${second}/members`, helper, { actor_id: agentId })).status, 200)

  const lines = await owner<{ action: string; actor_id: string; origin: string; meta: Record<string, unknown> }[]>`
    select action, actor_id, origin, meta from activity_event
    where workspace_id = ${boss.workspaceId} and meta->>'token_id' = ${helperId} order by id`
  assert.deepEqual(
    lines.map((l) => l.action),
    ['project.create', 'agent.connect', 'project.create', 'project.member.add'],
  )
  for (const l of lines) {
    assert.equal(l.actor_id, boss.ctx.actorId)
    assert.equal(l.origin, 'mcp')
    assert.equal(l.meta.via, 'admin_helper')
  }
  /* The owner's security record (Audit log): one row per use. */
  const uses = await owner`select 1 from security_event where kind = 'admin_helper_used' and meta->>'token_id' = ${helperId}`
  assert.equal(uses.length, 4)
  /* And the owner's inbox. */
  const notes = await owner<{ what: string }[]>`
    select what from notification where actor_id = ${boss.ctx.actorId} and workspace_id = ${boss.workspaceId}
      and what like 'Admin helper key:%' order by created_at`
  assert.equal(notes.length, 4, JSON.stringify(notes))
  const inbox = await send('GET', '/api/inbox', boss.token)
  assert.equal(inbox.status, 200)
  assert.ok(JSON.stringify(inbox.body).includes('Admin helper key:'), 'shown in the owner inbox')
})

test('line 5: switched off, expired or revoked, the key stops at once; rolled back, it is nobody', async () => {
  const { boss, helper, helperId } = await setUp('FailClosed')
  assert.equal((await send('POST', '/api/projects', helper, { name: 'On' })).status, 201)
  process.env.TUFF_ADMIN_HELPER = 'off'
  assert.equal((await send('POST', '/api/projects', helper, { name: 'Off' })).status, 401)
  assert.equal((await send('GET', '/api/projects', helper)).status, 401)
  assert.equal((await send('POST', '/api/tokens', boss.token, { name: 'H', delegated: true })).status, 403, 'none made while off')
  delete process.env.TUFF_ADMIN_HELPER
  assert.equal((await send('POST', '/api/projects', helper, { name: 'Unset' })).status, 401)
  /* An image from before (the one-argument lookup) never finds it. */
  const old = await owner`select * from auth_lookup_api_token(${hashToken(helper)})`
  assert.equal(old.length, 0)
  process.env.TUFF_ADMIN_HELPER = 'on'
  assert.equal((await send('POST', '/api/projects', helper, { name: 'Back on' })).status, 201)
  /* Expired. */
  await owner`update api_token set expires_at = now() - interval '1 second' where id = ${helperId}`
  assert.equal((await send('POST', '/api/projects', helper, { name: 'Expired' })).status, 401)
  /* The owner's ordinary session is as it was. */
  assert.equal((await send('POST', '/api/projects', boss.token, { name: 'Still works' })).status, 201)
  const made = await owner`select name from project where workspace_id = ${boss.workspaceId} and name in ('Off', 'Unset', 'Expired')`
  assert.equal(made.length, 0)
})

test(`the key is used ${HELPER_PER_DAY} times a day at most`, async () => {
  const { boss, helper, helperId } = await setUp('Capped')
  for (let i = 0; i < HELPER_PER_DAY - 1; i++) {
    await owner`
      insert into security_event (id, workspace_id, actor_id, kind, meta)
      values (${uuidv7()}, ${boss.workspaceId}, ${boss.ctx.actorId}, 'admin_helper_used', ${owner.json({ token_id: helperId })})`
  }
  assert.equal((await send('POST', '/api/projects', helper, { name: 'Last one' })).status, 201)
  assert.equal((await send('POST', '/api/projects', helper, { name: 'One too many' })).status, 429)
  /* Reads are not counted. */
  assert.equal((await send('GET', '/api/projects', helper)).status, 200)
})

test('ten at once under the cap: exactly the uses left get through', async () => {
  const { boss, helper, helperId } = await setUp('Burst')
  for (let i = 0; i < HELPER_PER_DAY - 3; i++) {
    await owner`
      insert into security_event (id, workspace_id, actor_id, kind, meta)
      values (${uuidv7()}, ${boss.workspaceId}, ${boss.ctx.actorId}, 'admin_helper_used', ${owner.json({ token_id: helperId })})`
  }
  const all = await Promise.all(
    Array.from({ length: 10 }, (_, i) => send('POST', '/api/projects', helper, { name: `${'ABCDEFGHIJ'[i]}${'KLMNOPQRST'[i]} burst` })),
  )
  assert.equal(all.filter((r) => r.status === 201).length, 3)
  assert.equal(all.filter((r) => r.status === 429).length, 7)
})

test('a refused request is logged once per key and path a minute, never its body', async () => {
  const { project, helper, helperId } = await setUp('RefusedLog')
  const rows = () =>
    owner<{ meta: Record<string, unknown>; at: Date }[]>`
      select meta, at from security_event where kind = 'admin_helper_refused' and meta->>'token_id' = ${helperId}`
  assert.equal((await send('DELETE', `/api/projects/${project}`, helper)).status, 403)
  const one = await rows()
  assert.equal(one.length, 1)
  assert.deepEqual(one[0]!.meta, { token_id: helperId, via: 'admin_helper', method: 'DELETE', path: `/api/projects/${project}` })
  assert.ok(one[0]!.at instanceof Date)
  const ten = await Promise.all(Array.from({ length: 10 }, () => send('DELETE', `/api/projects/${project}`, helper)))
  assert.ok(ten.every((r) => r.status === 403))
  assert.equal((await rows()).length, 1, 'a flood is one row a minute')
  const [p] = await owner<{ deleted_at: Date | null }[]>`select deleted_at from project where id = ${project}`
  assert.equal(p?.deleted_at, null)
})
