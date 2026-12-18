-- PASSO 2: APAGA TODAS as barbearias e TODAS as contas, menos as de administrador da plataforma.
-- NAO TEM VOLTA. Rode o 1-conferir-contas.sql antes e faca o backup.
-- Tudo roda junto: se der qualquer erro, nada e apagado.
begin;

do $$
declare
 keep int;
 r record;
begin
 select count(*) into keep from public.platform_admins where active;
 if keep=0 then
  raise exception 'Nenhuma conta de administrador ativa encontrada. Nada foi apagado.';
 end if;

 -- 1) Barbearias e tudo que pertence a elas (agenda, clientes, servicos, pedidos, feed...).
 execute 'truncate table public.barbershops cascade';

 -- 2) Registros ligados a contas que vao sair e que nao se apagam sozinhos.
 for r in
  select c.conrelid::regclass as tbl, a.attname as col
  from pg_constraint c
  join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
  where c.contype='f' and c.confrelid='auth.users'::regclass
   and c.confdeltype in ('a','r')
   and c.connamespace='public'::regnamespace
   and c.conrelid<>'public.platform_admins'::regclass
 loop
  execute format('delete from %s where %I is not null and %I not in (select user_id from public.platform_admins where active)',r.tbl,r.col,r.col);
 end loop;

 -- Arquivos enviados (storage) guardam quem enviou: so solta o vinculo, nao apaga o arquivo.
 for r in
  select c.conrelid::regclass as tbl, a.attname as col
  from pg_constraint c
  join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
  where c.contype='f' and c.confrelid='auth.users'::regclass
   and c.confdeltype in ('a','r')
   and c.connamespace not in ('public'::regnamespace,'auth'::regnamespace)
 loop
  execute format('update %s set %I=null where %I is not null and %I not in (select user_id from public.platform_admins where active)',r.tbl,r.col,r.col,r.col);
 end loop;

 -- 3) As contas (login), menos administradores.
 delete from auth.users u
 where not exists(select 1 from public.platform_admins pa where pa.user_id=u.id and pa.active);

 raise notice 'Pronto: ficaram % conta(s) de administrador.',keep;
end $$;

commit;

-- Conferencia final:
select u.email from auth.users u order by u.email;
select count(*) as barbearias from public.barbershops;
