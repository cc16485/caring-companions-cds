-- Follow-ups and to-do items as GoHighLevel Tasks (2026-12-07, Samantha: "Yes, build it", moving the hub's
-- Follow-ups and To-do tabs into GoHighLevel). One table: which hub card or to-do item has which GoHighLevel task.
-- Only the server reads or writes it (service role). No browser access at all. Safe to run twice.
create table if not exists public.cds_ghl_tasks (
  source       text not null check (source in ('followup', 'todo')),
  source_id    text not null,          -- followup: cds_tasks.id; todo: '<item id>@<Missouri day>' or '<item id>' (one-time)
  ghl_task_id  text not null,
  contact_id   text not null,          -- the GoHighLevel contact the task sits on
  assigned_to  text,                   -- GoHighLevel user id
  title        text,
  done         boolean not null default false,   -- completed in GoHighLevel (by us or by a person)
  done_by      text,                   -- 'hub' when the hub closed it, 'ghl' when a person did in GoHighLevel
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (source, source_id)
);
create index if not exists cds_ghl_tasks_open on public.cds_ghl_tasks (source) where not done;
alter table public.cds_ghl_tasks enable row level security;
revoke all on public.cds_ghl_tasks from anon, authenticated;

-- The switch. Starts in practice: it only counts what it would do. office_contact_id = the GoHighLevel contact
-- that holds to-do tasks (GoHighLevel tasks must sit on a contact); made on the first live run.
insert into public.cds_match_settings (key, value, updated_by)
values ('ghl_tasks', '{"live": false, "office_contact_id": null}'::jsonb, 'ghl_tasks.sql')
on conflict (key) do nothing;

notify pgrst, 'reload schema';
