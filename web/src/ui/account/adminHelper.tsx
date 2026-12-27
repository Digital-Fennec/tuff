import { api } from '../../data/api.js'
import { Create } from '../Create.jsx'

/*
 * Fennec: the admin helper key (`server/src/http/adminHelper.ts`).
 * The owner makes it here, signed in; it lasts 30 days, can only create
 * projects, add agents to projects and connect agents, and is revoked from
 * the list below like any token. English only: a Fennec screen.
 */
export const HELPER = {
  make: 'New admin helper key',
  placeholder: 'Who uses it? (e.g. Ayla)',
  badge: 'Admin helper',
  about:
    'An admin helper key can only create projects, add agents to projects and connect agents. It never adds people, deletes, shares or makes keys. It lasts 30 days.',
}

export function AdminHelperCreate({ onMade }: { onMade: (token: string) => Promise<void> }) {
  async function make(name: string) {
    const r = await api<{ token: string }>('/tokens', { method: 'POST', body: JSON.stringify({ name, delegated: true, ttl_days: 30 }) })
    await onMade(r.token)
  }
  return <Create label={HELPER.make} placeholder={HELPER.placeholder} variant="plain" onCreate={make} />
}
