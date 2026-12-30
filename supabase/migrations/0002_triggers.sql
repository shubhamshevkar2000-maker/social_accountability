-- CivicPulse database triggers (docs/03 §1, §7)

create or replace function on_auth_user_created() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into users (id) values (new.id) on conflict do nothing;
  return new;
end $$;

create trigger auth_user_created after insert on auth.users
  for each row execute function on_auth_user_created();

create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger issues_set_updated_at before update on issues
  for each row execute function set_updated_at();

create trigger push_tokens_set_updated_at before update on push_tokens
  for each row execute function set_updated_at();

create or replace function broadcast_issue() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p jsonb := jsonb_build_object(
    'issueId', new.id,
    'status', new.status,
    'verificationStatus', new.verification_status,
    'updatedAt', new.updated_at
  );
begin
  if tg_op = 'UPDATE'
     and new.status is not distinct from old.status
     and new.verification_status is not distinct from old.verification_status
     and new.is_hidden is not distinct from old.is_hidden then
    return new;
  end if;

  perform realtime.send(p, 'issue.changed', 'issue:' || new.id, false);

  if new.ward_id is not null
     and not new.is_hidden
     and new.verification_status not in ('flagged', 'rejected', 'manual_review') then
    perform realtime.send(p, 'issue.changed', 'ward:' || new.ward_id, false);
  end if;

  return new;
end $$;

create trigger issues_broadcast after insert or update on issues
  for each row execute function broadcast_issue();
