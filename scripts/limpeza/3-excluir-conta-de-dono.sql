-- Exclui a conta de um DONO que pediu exclusao pelo app (aparece como alerta no painel).
-- ANTES: cancele a assinatura dele na SyncPay.
-- Troque o e-mail abaixo e rode tudo. A barbearia fica suspensa (clientes nao agendam mais)
-- e o login do dono e apagado. NAO TEM VOLTA.
begin;
do $$
declare
 alvo text:='EMAIL_DO_DONO@exemplo.com';
 u uuid; s record;
begin
 select id into u from auth.users where lower(email)=lower(alvo);
 if u is null then raise exception 'Nao achei conta com o e-mail %',alvo; end if;
 if exists(select 1 from public.platform_admins where user_id=u) then raise exception 'Essa e conta de administrador. Nada foi feito.'; end if;
 for s in select barbershop_id from public.memberships where user_id=u and role='OWNER' loop
  update public.barbershops set platform_status='suspended' where id=s.barbershop_id;
 end loop;
 perform fio_private.anonymize_account(u);
 update public.account_deletion_requests set status='done',processed_at=now() where user_id=u;
 update public.platform_alerts set status='resolved',resolved_at=now() where dedup_key='account-deletion:'||u;
 raise notice 'Pronto: conta de % excluida.',alvo;
end $$;
commit;
