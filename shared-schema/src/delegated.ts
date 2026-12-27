import type { Action, PermissionInput } from './permissions.js'

/*
 * Fennec: the admin helper key (`FENNEC-DEPLOY.md`).
 *
 * An owner's token, made by the owner in a session of their own, that lets
 * an assistant do three additive things without a click: make a project,
 * put an AGENT on a project, and connect a new agent. A closed list, as a
 * board's is: anything not written here is refused, so whatever the product
 * adds next is refused to the key by not being written here.
 *
 * Never a person put on a project (only an agent account), never a right
 * chosen for them, never a key made, nothing deleted, archived, shared or
 * paid for. Reads to find ids are the two reads below.
 */
export const DELEGATED_MAY: readonly Action[] = ['project.create', 'project.member.add', 'agent.connect', 'people.read', 'agent.use']

/**
 * `can()` for the admin helper key.
 *
 * `rest` is the matrix itself, asked after the closed list as the owner in
 * person would be: the key's other refusals (an unproved address, a host's
 * session, a limited token) still hold, and the owner's own rights are the
 * ceiling. Passed in rather than imported, so this file stays a leaf.
 */
export function delegatedCan(
  action: Action,
  input: PermissionInput,
  rest: (action: Action, input: PermissionInput) => boolean,
): boolean {
  if (!DELEGATED_MAY.includes(action)) return false
  /* The owner's key, as the owner: nobody else's, never an agent's, never
     one that only reads, never narrowed to some projects. */
  if (input.role !== 'owner' || input.agent === true) return false
  if (input.readOnly === true || input.trialRun === true || input.tokenLimited === true) return false
  if (input.board === true || input.feedbackPage === true || input.unproved === true || input.onAHost === true) return false
  /* Agents only: the one put on the project must be an agent account,
     said by the server from the row, never by the caller. */
  if (action === 'project.member.add' && input.targetAgent !== true) return false
  return rest(action, { ...input, delegated: false, viaMcp: false })
}
