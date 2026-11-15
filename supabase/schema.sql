-- REUDE platform · Supabase schema: users (profiles), products, orders, payments
-- Safe to run more than once. Run in Supabase → SQL Editor, or let Claude apply it through the Supabase connector.

create extension if not exists pgcrypto;

-- ───────────── users (one profile per Supabase Auth user) ─────────────
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text,
  full_name   text,
  phone       text,
  role        text not null default 'Customer' check (role in ('Admin','Engineer','Worker','Customer')),
  created_at  timestamptz not null default now()
);

-- ───────────── products ─────────────
create table if not exists public.products (
  id           text primary key,
  name         text not null,
  revision     text,
  description  text,
  unit_price   numeric(12,2) not null default 0,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

-- ───────────── orders (code = the ORD-xxxx used in tracking links) ─────────────
create table if not exists public.orders (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique,
  customer_id    uuid references public.profiles(id) on delete set null,
  customer_name  text not null,
  customer_phone text,
  customer_email text,
  address        text,
  customer_po    text,
  product_id     text references public.products(id),
  quantity       integer not null default 1 check (quantity > 0),
  unit_price     numeric(12,2) not null default 0,
  stage          integer not null default 1 check (stage between 1 and 8),   -- 1 PO Received … 7 Testing/QA, 8 Delivered
  status         text not null default 'Open',
  expected_date  date,
  delivered_at   timestamptz,
  created_by     uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists orders_customer_idx on public.orders(customer_id);
create index if not exists orders_product_idx on public.orders(product_id);
create index if not exists orders_created_by_idx on public.orders(created_by);

-- ───────────── payments ─────────────
create table if not exists public.payments (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references public.orders(id) on delete cascade,
  amount      numeric(12,2) not null check (amount >= 0),
  gst_amount  numeric(12,2) not null default 0,
  method      text not null default 'UPI',
  status      text not null default 'Pending' check (status in ('Pending','Claimed','Received','Failed','Refunded')),
  reference   text,
  paid_at     timestamptz,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists payments_order_idx on public.payments(order_id);
create index if not exists payments_created_by_idx on public.payments(created_by);

-- ───────────── helpers ─────────────
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'Admin') $$;
create or replace function public.is_staff() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.profiles where id = (select auth.uid()) and role in ('Admin','Engineer')) $$;

-- new sign-up -> profile. The very first account becomes Admin, everyone after is a Customer.
-- (Role in the sign-up form is ignored on purpose: nobody can make themselves Admin.)
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, phone, role)
  values (new.id, new.email, nullif(new.raw_user_meta_data->>'full_name',''), nullif(new.raw_user_meta_data->>'phone',''),
          case when exists (select 1 from public.profiles) then 'Customer' else 'Admin' end)
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- only an Admin (or the SQL editor) can change a role
create or replace function public.guard_profile() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and (select auth.uid()) is not null and not public.is_admin() then new.role := old.role; end if;
  new.id := old.id;
  return new;
end $$;
drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles for each row execute function public.guard_profile();

create or replace function public.touch_updated_at() returns trigger language plpgsql set search_path = public as $$ begin new.updated_at := now(); return new; end $$;
drop trigger if exists orders_touch on public.orders;
create trigger orders_touch before update on public.orders for each row execute function public.touch_updated_at();

-- ───────────── security (row level security) ─────────────
alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.orders   enable row level security;
alter table public.payments enable row level security;

drop policy if exists profiles_read   on public.profiles; create policy profiles_read   on public.profiles for select to authenticated using (id = (select auth.uid()) or public.is_staff());
drop policy if exists profiles_update on public.profiles; create policy profiles_update on public.profiles for update to authenticated using (id = (select auth.uid()) or public.is_admin()) with check (id = (select auth.uid()) or public.is_admin());

drop policy if exists products_read       on public.products; create policy products_read       on public.products for select to authenticated using (active or public.is_staff());
drop policy if exists products_read_anon  on public.products; create policy products_read_anon  on public.products for select to anon using (active);
drop policy if exists products_insert     on public.products; create policy products_insert     on public.products for insert to authenticated with check (public.is_staff());
drop policy if exists products_update     on public.products; create policy products_update     on public.products for update to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists products_delete     on public.products; create policy products_delete     on public.products for delete to authenticated using (public.is_staff());

drop policy if exists orders_read   on public.orders; create policy orders_read   on public.orders for select to authenticated using (public.is_admin());
drop policy if exists orders_insert on public.orders; create policy orders_insert on public.orders for insert to authenticated with check (public.is_staff() or customer_id = (select auth.uid()));
drop policy if exists orders_write  on public.orders; create policy orders_write  on public.orders for update to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists orders_delete on public.orders; create policy orders_delete on public.orders for delete to authenticated using (public.is_admin());

drop policy if exists payments_read   on public.payments; create policy payments_read   on public.payments for select to authenticated using (public.is_admin());
drop policy if exists payments_insert on public.payments; create policy payments_insert on public.payments for insert to authenticated with check (public.is_staff());
drop policy if exists payments_update on public.payments; create policy payments_update on public.payments for update to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists payments_delete on public.payments; create policy payments_delete on public.payments for delete to authenticated using (public.is_staff());

grant usage on schema public to anon, authenticated;
grant select on public.products to anon;
grant select, insert, update, delete on public.products, public.orders, public.payments to authenticated;
grant select, update on public.profiles to authenticated;

-- public order tracking without login: only safe columns, one order at a time
create or replace function public.track_order(p_code text)
returns table (code text, product_name text, quantity integer, stage integer, status text, expected_date date, delivered_at timestamptz)
language sql stable security definer set search_path = public as $$
  select o.code, p.name, o.quantity, o.stage, o.status, o.expected_date, o.delivered_at
  from public.orders o left join public.products p on p.id = o.product_id where o.code = upper(p_code) limit 1
$$;
grant execute on function public.track_order(text) to anon, authenticated;

-- hardening: trigger functions are never callable through the API; role helpers only for signed-in users
revoke execute on function public.guard_profile() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.is_staff() from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_staff() to authenticated;

-- starter product
insert into public.products (id, name, revision, description, unit_price)
values ('TBD-20KG-R1', 'DynoX 20 thrust stand', 'R1', 'Thrust and torque test stand for motors up to 20 kg thrust.', 0)
on conflict (id) do nothing;

-- =====================================================================================
-- TEAM RULES (kept in sync with the live project). Run after the sections above; safe to re-run.
--  * Not logged in (anon): no access to orders, payments, files or storage.
--  * Any logged-in user: read ALL orders and payments, accept an order once (accept_order), read shared files.
--  * Admin only: create / edit / delete orders, create / edit / delete payments, upload / delete files.
-- =====================================================================================
alter table public.orders add column if not exists accepted_by uuid references public.profiles(id) on delete set null;
alter table public.orders add column if not exists accepted_by_name text;
alter table public.orders add column if not exists accepted_at timestamptz;
alter table public.orders drop constraint if exists orders_stage_check;
alter table public.orders add constraint orders_stage_check check (stage between 1 and 8);   -- stage is an integer 1..8 (never text)

create table if not exists public.files (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  file_url text,
  file_path text not null unique,                       -- {user_id}/{timestamp}-{filename} inside bucket app-uploads
  file_type text,
  file_size bigint check (file_size between 0 and 10485760),
  uploaded_by uuid references public.profiles(id) on delete set null,
  uploaded_by_name text,
  shared boolean not null default true,                 -- "Shared with team"
  related_type text check (related_type in ('order','task','procurement','general')),
  related_id text,
  created_at timestamptz not null default now()
);
alter table public.files enable row level security;

drop policy if exists orders_read on public.orders;     create policy orders_read on public.orders for select to authenticated using (true);
drop policy if exists orders_insert on public.orders;   create policy orders_insert on public.orders for insert to authenticated with check (public.is_admin());
drop policy if exists orders_write on public.orders;    create policy orders_write on public.orders for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists orders_delete on public.orders;   create policy orders_delete on public.orders for delete to authenticated using (public.is_admin());
drop policy if exists payments_read on public.payments;   create policy payments_read on public.payments for select to authenticated using (true);   -- everyone logged in can VIEW payments; only Admin can change them
drop policy if exists payments_insert on public.payments; create policy payments_insert on public.payments for insert to authenticated with check (public.is_admin());
drop policy if exists payments_update on public.payments; create policy payments_update on public.payments for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists payments_delete on public.payments; create policy payments_delete on public.payments for delete to authenticated using (public.is_admin());

drop policy if exists files_select_own_or_admin on public.files;
create policy files_select_own_or_admin on public.files for select to authenticated using (shared or uploaded_by = (select auth.uid()) or public.is_admin());
drop policy if exists files_insert_own on public.files;
create policy files_insert_own on public.files for insert to authenticated with check (public.is_admin() and uploaded_by = (select auth.uid()) and file_path like (select auth.uid())::text || '/%');
drop policy if exists files_delete_own_or_admin on public.files;
create policy files_delete_own_or_admin on public.files for delete to authenticated using (public.is_admin());

-- private bucket, 10 MB, jpg / png / pdf / doc / docx / xlsx / csv
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('app-uploads', 'app-uploads', false, 10485760, array['image/jpeg','image/png','application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/csv','application/vnd.ms-excel'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists app_uploads_insert_own on storage.objects;
create policy app_uploads_insert_own on storage.objects for insert to authenticated with check (bucket_id = 'app-uploads' and public.is_admin() and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists app_uploads_select_own_or_admin on storage.objects;
create policy app_uploads_select_own_or_admin on storage.objects for select to authenticated using (bucket_id = 'app-uploads' and (public.is_admin() or exists (select 1 from public.files f where f.file_path = objects.name)));
drop policy if exists app_uploads_delete_own_or_admin on storage.objects;
create policy app_uploads_delete_own_or_admin on storage.objects for delete to authenticated using (bucket_id = 'app-uploads' and public.is_admin());

-- any signed-in person can accept an order once; the name and time are written by the database, not the browser
create or replace function public.accept_order(p_code text) returns public.orders
language plpgsql security definer set search_path to 'public' as $$
declare v_uid uuid := (select auth.uid()); v_name text; v_order public.orders;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  select o.* into v_order from public.orders o where o.code = p_code for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.accepted_at is not null then raise exception 'Order already accepted by %', coalesce(v_order.accepted_by_name, 'another team member'); end if;
  select coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1)) into v_name from public.profiles p where p.id = v_uid;
  update public.orders o set accepted_by = v_uid, accepted_by_name = v_name, accepted_at = now() where o.id = v_order.id and o.accepted_at is null returning o.* into v_order;
  return v_order;
end $$;
revoke execute on function public.accept_order(text) from public, anon;
grant execute on function public.accept_order(text) to authenticated;

-- least privilege on the tables (RLS above does the row filtering)
revoke all on public.orders, public.payments, public.files from anon;
revoke truncate, references, trigger on public.orders, public.payments, public.files, public.products, public.profiles from anon, authenticated;

-- =====================================================================================
-- OPEN MODE (owner's decision, supersedes the login-only rules above): the app has NO login page.
-- The browser talks to Supabase with the public key (role anon), so these tables and the app-uploads bucket are open to everyone with the link.
-- Orders and payments: read, create, edit (no delete). Files and storage objects: read, upload, delete. Profiles stay private.
-- =====================================================================================
grant select, insert, update on public.orders, public.payments to anon;
grant select, insert, delete on public.files to anon;
grant select, insert on public.products to anon;
alter policy orders_read on public.orders to anon, authenticated using (true);
alter policy orders_insert on public.orders to anon, authenticated with check (true);
alter policy orders_write on public.orders to anon, authenticated using (true) with check (true);
alter policy payments_read on public.payments to anon, authenticated using (true);
alter policy payments_insert on public.payments to anon, authenticated with check (true);
alter policy payments_update on public.payments to anon, authenticated using (true) with check (true);
alter policy files_select_own_or_admin on public.files to anon, authenticated using (true);
alter policy files_insert_own on public.files to anon, authenticated with check (true);
alter policy files_delete_own_or_admin on public.files to anon, authenticated using (true);
alter policy products_insert on public.products to anon, authenticated with check (true);
alter policy app_uploads_insert_own on storage.objects to anon, authenticated with check (bucket_id = 'app-uploads');
alter policy app_uploads_select_own_or_admin on storage.objects to anon, authenticated using (bucket_id = 'app-uploads');
alter policy app_uploads_delete_own_or_admin on storage.objects to anon, authenticated using (bucket_id = 'app-uploads');

create or replace function public.accept_order(p_code text, p_name text) returns public.orders
language plpgsql security definer set search_path to 'public' as $$
declare v_uid uuid := (select auth.uid()); v_name text; v_order public.orders;
begin
  select o.* into v_order from public.orders o where o.code = p_code for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.accepted_at is not null then raise exception 'Order already accepted by %', coalesce(v_order.accepted_by_name, 'another team member'); end if;
  v_name := left(btrim(coalesce(p_name, '')), 80);
  if v_name = '' and v_uid is not null then select coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1)) into v_name from public.profiles p where p.id = v_uid; end if;
  if coalesce(v_name, '') = '' then raise exception 'Pick who you are first'; end if;
  update public.orders o set accepted_by = v_uid, accepted_by_name = v_name, accepted_at = now() where o.id = v_order.id and o.accepted_at is null returning o.* into v_order;
  return v_order;
end $$;
revoke execute on function public.accept_order(text, text) from public;
grant execute on function public.accept_order(text, text) to anon, authenticated;
