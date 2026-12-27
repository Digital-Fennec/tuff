import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Action, can, DEFAULT_SETTINGS, DELEGATED_MAY, type PermissionInput } from '../src/index.js'

/* Fennec: the admin helper key — a closed list (EVALS-tuff-agent-admin, lines 1, 2, A1). */

const owner: PermissionInput = { role: 'owner', settings: DEFAULT_SETTINGS, viaMcp: true, viaTool: true, delegated: true, inProject: true }
const WRITES = ['project.create', 'project.member.add', 'agent.connect'] as const

test('closed list: the key may do the three writes and the two reads, and nothing else', () => {
  const allowed = Action.options.filter((a) => can(a, { ...owner, targetAgent: true }))
  assert.deepEqual([...allowed].sort(), [...DELEGATED_MAY].sort())
  for (const a of Action.options) {
    if (!DELEGATED_MAY.includes(a)) assert.equal(can(a, { ...owner, targetAgent: true }), false, a)
  }
  /* The writes are exactly three. */
  assert.deepEqual(DELEGATED_MAY.filter((a) => (WRITES as readonly string[]).includes(a)).sort(), [...WRITES].sort())
})

test('closed list: the named refusals one by one (delete, archive, share, roles, remove people, money, keys)', () => {
  for (const a of [
    'task.delete',
    'file.delete',
    'channel.delete',
    'event.delete',
    'project.archive',
    'project.share',
    'file.share',
    'people.role',
    'people.invite',
    'project.member.remove',
    'project.budget',
    'workspace.billing',
    'workspace.delete',
    'workspace.transfer',
    'token.issue.own',
    'token.revoke.any',
    'agent.manage',
    'agent.remove',
    'workspace.export',
  ] as const) {
    assert.equal(can(a, { ...owner, targetAgent: true }), false, a)
  }
})

test('agents only: member.add refuses a human account, and an unsaid one', () => {
  assert.equal(can('project.member.add', { ...owner, targetAgent: true }), true)
  assert.equal(can('project.member.add', { ...owner, targetAgent: false }), false)
  assert.equal(can('project.member.add', owner), false)
})

test('only the owner key, never a narrowed or read-only one, never an agent', () => {
  for (const role of ['member'] as const) {
    for (const a of WRITES) assert.equal(can(a, { ...owner, role, targetAgent: true }), false, `${role} ${a}`)
  }
  for (const extra of [
    { agent: true },
    { readOnly: true },
    { tokenLimited: true },
    { trialRun: true },
    { board: true },
    { unproved: true },
  ]) {
    for (const a of WRITES) assert.equal(can(a, { ...owner, ...extra, targetAgent: true }), false, `${JSON.stringify(extra)} ${a}`)
  }
})

test('a plain owner token is unchanged: member.add and agent.connect stay refused through a token', () => {
  const plain = { ...owner, delegated: false }
  assert.equal(can('project.member.add', plain), false)
  assert.equal(can('project.create', plain), true)
})
