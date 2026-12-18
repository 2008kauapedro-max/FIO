-- PASSO 1 (so leitura, nao apaga nada).
-- Mostra quais contas ficam (administradores da plataforma) e quantas serao apagadas.
select 'FICA' as situacao, u.email, pa.display_name as nome, u.created_at
from auth.users u join public.platform_admins pa on pa.user_id=u.id and pa.active
union all
select 'SERA APAGADA', u.email, coalesce(u.raw_user_meta_data->>'display_name',''), u.created_at
from auth.users u
where not exists(select 1 from public.platform_admins pa where pa.user_id=u.id and pa.active)
order by 1,4;

select (select count(*) from public.barbershops) as barbearias_que_serao_apagadas,
       (select count(*) from auth.users u where not exists(select 1 from public.platform_admins pa where pa.user_id=u.id and pa.active)) as contas_que_serao_apagadas,
       (select count(*) from public.platform_admins where active) as contas_que_ficam;
