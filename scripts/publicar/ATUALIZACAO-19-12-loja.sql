-- ATUALIZACAO 19/12 (parte 2): copie TUDO (Ctrl+A, Ctrl+C), cole no SQL Editor do Supabase e clique em Run.

-- FIO Store: produtos indicados (links de afiliado) para donos e barbeiros.
-- So o admin da plataforma cadastra/edita. Donos e barbeiros veem os ativos.
create table if not exists public.fio_store_products(
 id uuid primary key default gen_random_uuid(),
 name text not null check(length(trim(name)) between 2 and 140),
 category text not null default 'acessorios' check(category in ('maquinas','laminas','cuidados','acessorios','moveis')),
 description text check(description is null or length(description)<=400),
 image_url text check(image_url is null or image_url ~ '^https://'),
 price_cents integer check(price_cents is null or price_cents between 0 and 100000000),
 rating numeric(2,1) check(rating is null or rating between 0 and 5),
 affiliate_url text not null check(affiliate_url ~ '^https://'),
 featured boolean not null default false,
 active boolean not null default true,
 sort_order integer not null default 0,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.fio_store_products enable row level security;
revoke all on public.fio_store_products from public,anon;
grant select,insert,update,delete on public.fio_store_products to authenticated;

drop policy if exists fio_store_read on public.fio_store_products;
create policy fio_store_read on public.fio_store_products for select to authenticated using(
 (select fio_private.is_platform_admin())
 or (active and exists(select 1 from public.memberships m where m.user_id=(select auth.uid()) and m.active and m.role in ('OWNER','BARBER')))
);
drop policy if exists fio_store_admin_write on public.fio_store_products;
create policy fio_store_admin_write on public.fio_store_products for all to authenticated
 using((select fio_private.is_platform_admin())) with check((select fio_private.is_platform_admin()));
