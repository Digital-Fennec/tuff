/*
 * Fennec: the admin helper key (`FENNEC-DEPLOY.md`).
 *
 * - `api_token.delegated`: an owner's token that `can()` answers from
 *   `DELEGATED_MAY` alone. Made only by the owner in a session of their own
 *   (`tokens.ts`); the row holds it to 30 days, no project list and never
 *   a trial run's. Made read-only later, it only narrows.
 * - `auth_lookup_api_token` takes a second argument, whether the server
 *   understands delegated tokens (env `TUFF_ADMIN_HELPER=on`). Asked the old
 *   way (one argument), as an older image asks it, a delegated token is not
 *   found: rolling the image back fails closed, never into an owner's full
 *   token.
 *
 * Rows: none changed (a column with a default). Locks: api_token briefly.
 */
set local lock_timeout = '3s';

alter table api_token add column delegated boolean not null default false;
alter table api_token add constraint api_token_delegated_narrow check (
  not delegated
  or (expires_at <= created_at + interval '30 days 1 hour'
      and cardinality(project_ids) = 0
      and run_id is null)
);
grant select (delegated) on api_token to tracker_app;

drop function auth_lookup_api_token(text);
create function auth_lookup_api_token(p_hash text, p_helper boolean default false)
returns table (actor_id uuid, workspace_id uuid, token_id uuid, project_ids uuid[], read_only boolean, run_id uuid, delegated boolean)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return query
    update api_token t
    set last_used_at = now()
    where t.token_hash = p_hash
      and t.revoked_at is null
      and t.expires_at > now()
      and t.deleted_at is null
      /* A delegated token only for a server that knows what one is. */
      and (not t.delegated or coalesce(p_helper, false))
      and (t.run_id is null or exists (
        select 1 from agent_run r
        where r.id = t.run_id and r.state = 'running' and r.trial and r.agent_id = t.actor_id))
    returning t.actor_id, t.workspace_id, t.id, t.project_ids,
              t.read_only or t.run_id is not null
                or coalesce((select g.read_only from agent g where g.actor_id = t.actor_id), false),
              t.run_id,
              t.delegated;
end $$;
revoke execute on function auth_lookup_api_token(text, boolean) from public;
grant execute on function auth_lookup_api_token(text, boolean) to tracker_app;
