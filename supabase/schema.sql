-- Schema for the TaskApp board (applied to the Supabase project as migration
-- "kanban_board_schema"). Kept here for reference / re-creating the database.
-- No login by design: the anon role can read and write the kb_* tables only.

create table public.kb_members (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  color text not null default '#3d6b9e',
  position double precision not null default 0,
  created_at timestamptz not null default now()
);

create table public.kb_boards (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  emoji text not null default '📋',
  background text not null default 'forest',
  position double precision not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.kb_lists (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.kb_boards(id) on delete cascade,
  name text not null,
  color text,
  position double precision not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.kb_labels (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.kb_boards(id) on delete cascade,
  name text not null default '',
  color text not null,
  position double precision not null default 0,
  created_at timestamptz not null default now()
);

create table public.kb_cards (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.kb_boards(id) on delete cascade,
  list_id uuid not null references public.kb_lists(id) on delete cascade,
  title text not null,
  description text not null default '',
  position double precision not null default 0,
  start_date date,
  due_date date,
  priority text not null default 'none' check (priority in ('none','low','medium','high','urgent')),
  cover text,
  label_ids uuid[] not null default '{}',
  member_ids uuid[] not null default '{}',
  checklist jsonb not null default '[]'::jsonb,
  done boolean not null default false,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.kb_comments (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references public.kb_cards(id) on delete cascade,
  member_id uuid references public.kb_members(id) on delete set null,
  body text not null,
  created_at timestamptz not null default now()
);

create index kb_lists_board_id_idx on public.kb_lists(board_id);
create index kb_labels_board_id_idx on public.kb_labels(board_id);
create index kb_cards_board_id_idx on public.kb_cards(board_id);
create index kb_cards_list_id_idx on public.kb_cards(list_id);
create index kb_comments_card_id_idx on public.kb_comments(card_id);
create index kb_comments_member_id_idx on public.kb_comments(member_id);

create or replace function public.kb_touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger kb_boards_touch before update on public.kb_boards
  for each row execute function public.kb_touch_updated_at();
create trigger kb_lists_touch before update on public.kb_lists
  for each row execute function public.kb_touch_updated_at();
create trigger kb_cards_touch before update on public.kb_cards
  for each row execute function public.kb_touch_updated_at();

do $$
declare t text;
begin
  foreach t in array array['kb_members','kb_boards','kb_lists','kb_labels','kb_cards','kb_comments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "team read" on public.%I for select to anon, authenticated using (true)', t);
    execute format('create policy "team insert" on public.%I for insert to anon, authenticated with check (true)', t);
    execute format('create policy "team update" on public.%I for update to anon, authenticated using (true) with check (true)', t);
    execute format('create policy "team delete" on public.%I for delete to anon, authenticated using (true)', t);
    execute format('alter publication supabase_realtime add table public.%I', t);
  end loop;
end $$;

-- Who added a card (the teammate picked under "Who are you?"; not a login)
alter table public.kb_cards add column if not exists created_by uuid references public.kb_members(id) on delete set null;
create index if not exists kb_cards_created_by_idx on public.kb_cards(created_by);
