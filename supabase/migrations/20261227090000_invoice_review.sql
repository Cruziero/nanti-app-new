alter table public.waiting_items
  add column follow_up_version uuid not null default gen_random_uuid(),
  add column draft_version uuid,
  add column pending_draft text,
  add column next_delivery_at timestamptz,
  add constraint waiting_draft_matches_occurrence check (
    (draft_version is null and pending_draft is null) or
    (draft_version is not null and draft_version = follow_up_version and pending_draft is not null
      and status = 'waiting' and auto_follow_up_enabled and follow_up_at is not null)
  );

create unique index waiting_invoice_source_once
  on public.waiting_items (user_id, quote)
  where semantic_context->>'workflow' = 'invoice-review-v1' and status = 'waiting';

create function public.rotate_waiting_occurrence() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' or
    (new.status, new.follow_up_at, new.auto_follow_up_enabled, new.title, new.person_id,
     new.person_name, new.semantic_context, new.user_id, new.quote)
    is distinct from
    (old.status, old.follow_up_at, old.auto_follow_up_enabled, old.title, old.person_id,
     old.person_name, old.semantic_context, old.user_id, old.quote) then
    new.follow_up_version := gen_random_uuid();
    new.draft_version := null;
    new.pending_draft := null;
    new.next_delivery_at := null;
  else
    new.follow_up_version := old.follow_up_version;
  end if;
  return new;
end
$$;

create trigger rotate_waiting_occurrence before insert or update on public.waiting_items
for each row execute function public.rotate_waiting_occurrence();

create function public.prepare_invoice_review(
  p_id uuid, p_user uuid, p_version uuid, p_at timestamptz, p_tick timestamptz, p_body text
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update public.waiting_items
     set pending_draft = p_body, draft_version = follow_up_version
   where id = p_id and user_id = p_user and status = 'waiting' and auto_follow_up_enabled
     and semantic_context->>'workflow' = 'invoice-review-v1'
     and follow_up_version = p_version and follow_up_at = p_at
     and follow_up_at <= p_tick and draft_version is null;
  return found;
end
$$;

revoke execute on function public.prepare_invoice_review(uuid,uuid,uuid,timestamptz,timestamptz,text)
  from public, anon, authenticated;
grant execute on function public.prepare_invoice_review(uuid,uuid,uuid,timestamptz,timestamptz,text)
  to service_role;
