-- Exclusao de conta pelo proprio app (exigencia do Google Play e da LGPD).
-- Cliente e profissional: a conta e apagada na hora (dados pessoais removidos/anonimizados,
-- login bloqueado). O historico da barbearia fica, mas sem nome nem telefone.
-- Dono: fica como pedido para a plataforma (precisa encerrar a barbearia e a assinatura).

create table if not exists public.account_deletion_requests(
 user_id uuid primary key,
 barbershop_id uuid references public.barbershops(id) on delete set null,
 role text not null,
 reason text not null default '' check(length(reason)<=500),
 status text not null default 'pending' check(status in ('pending','done')),
 created_at timestamptz not null default now(),
 processed_at timestamptz
);
alter table public.account_deletion_requests enable row level security;
drop policy if exists account_deletion_own on public.account_deletion_requests;
create policy account_deletion_own on public.account_deletion_requests for select to authenticated using(user_id=auth.uid());
revoke insert,update,delete on public.account_deletion_requests from anon,authenticated;
grant select on public.account_deletion_requests to authenticated;

-- Remove os dados pessoais de uma conta e bloqueia o login.
create or replace function fio_private.anonymize_account(p_user uuid) returns void
language plpgsql security definer set search_path='' as $$
declare cols text;
begin
 if p_user is null then raise exception 'INVALID_DATA'; end if;

 -- Horarios futuros do cliente sao cancelados (a vaga volta para a agenda).
 update public.appointments a set status='cancelled',cancelled_by_role='CLIENT'
  from public.customers c
  where c.user_id=p_user and a.client_id=c.id and a.barbershop_id=c.barbershop_id
   and a.starts_at>now() and a.status in ('scheduled','confirmed');

 update public.customers set name='Cliente removido',phone=null,user_id=null where user_id=p_user;
 update public.memberships set display_name='Conta excluída',phone=null,avatar_url=null,avatar_asset_path=null,active=false where user_id=p_user;
 delete from public.feed_posts where author_id=p_user;
 delete from public.notifications where user_id=p_user;
 delete from public.push_subscriptions where user_id=p_user;

 -- Login: tira e-mail, telefone e dados do Google; bloqueia para sempre.
 select string_agg(column_name,',') into cols from information_schema.columns where table_schema='auth' and table_name='users';
 if cols like '%email%' then execute 'update auth.users set email=$2 where id=$1' using p_user,'excluido-'||p_user||'@fio.invalid'; end if;
 if cols like '%phone%' then execute 'update auth.users set phone=null where id=$1' using p_user; end if;
 if cols like '%raw_user_meta_data%' then execute 'update auth.users set raw_user_meta_data=''{}''::jsonb where id=$1' using p_user; end if;
 if cols like '%encrypted_password%' then execute 'update auth.users set encrypted_password='''' where id=$1' using p_user; end if;
 if cols like '%banned_until%' then execute 'update auth.users set banned_until=''infinity'' where id=$1' using p_user; end if;
 if to_regclass('auth.identities') is not null then execute 'delete from auth.identities where user_id=$1' using p_user; end if;
 if to_regclass('auth.sessions') is not null then execute 'delete from auth.sessions where user_id=$1' using p_user; end if;
 if to_regclass('auth.refresh_tokens') is not null then execute 'delete from auth.refresh_tokens where user_id::text=$1::text' using p_user; end if;
end $$;
revoke all on function fio_private.anonymize_account(uuid) from public,anon,authenticated;

-- Chamado pelo app quando a pessoa confirma "Excluir minha conta".
-- Retorna 'deleted' (apagada na hora) ou 'requested' (dono: pedido registrado).
create or replace function public.fio_request_account_deletion(p_shop uuid,p_reason text default '') returns text
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); r text; owner_of int;
begin
 if u is null then raise exception 'FORBIDDEN'; end if;
 r:=public.member_role(p_shop);
 if r is null then raise exception 'FORBIDDEN'; end if;

 select count(*) into owner_of from public.memberships where user_id=u and role='OWNER' and active;
 if owner_of>0 then
  insert into public.account_deletion_requests(user_id,barbershop_id,role,reason)
   values(u,p_shop,'OWNER',left(coalesce(p_reason,''),500))
   on conflict(user_id) do update set reason=excluded.reason,status='pending';
  insert into public.platform_alerts(type,severity,title,description,barbershop_id,entity_type,entity_id,dedup_key)
   values('account_deletion','warning','Pedido de exclusão de conta de dono',
    'Um dono pediu para excluir a conta. Cancele a assinatura na SyncPay e rode scripts/limpeza/3-excluir-conta-de-dono.sql em até 15 dias.',
    p_shop,'user',u,'account-deletion:'||u)
   on conflict(dedup_key) do update set status='open';
  return 'requested';
 end if;

 if r='BARBER' and exists(select 1 from public.appointments where barber_id=u and starts_at>now() and status in ('scheduled','confirmed')) then
  raise exception 'HAS_FUTURE_APPOINTMENTS';
 end if;

 perform fio_private.anonymize_account(u);
 insert into public.account_deletion_requests(user_id,barbershop_id,role,reason,status,processed_at)
  values(u,p_shop,r,left(coalesce(p_reason,''),500),'done',now())
  on conflict(user_id) do update set status='done',processed_at=now();
 return 'deleted';
end $$;
revoke all on function public.fio_request_account_deletion(uuid,text) from public,anon;
grant execute on function public.fio_request_account_deletion(uuid,text) to authenticated;
