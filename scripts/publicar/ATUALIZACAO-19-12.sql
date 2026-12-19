-- ATUALIZACAO 19/12: copie TUDO (Ctrl+A, Ctrl+C), cole no SQL Editor do Supabase e clique em Run.

-- ===== 20261219010000_status_da_conta =====
-- Diz se um e-mail ja tem conta no FIO (para a tela de entrar explicar o erro certo).
-- So o servidor chama (service_role), com limite de tentativas por IP.
-- Retorna: 'none' (sem conta), 'unconfirmed' (falta confirmar e-mail),
-- 'google' (entra so pelo Google) ou 'ok' (conta normal: senha errada).
create or replace function public.fio_account_status(p_email text) returns text
language plpgsql security definer set search_path='' as $$
declare uid uuid; confirmed timestamptz; has_google boolean; has_email boolean;
begin
 if p_email is null or length(trim(p_email))<5 then return 'none'; end if;
 select u.id,u.email_confirmed_at into uid,confirmed from auth.users u where lower(u.email)=lower(trim(p_email)) limit 1;
 if uid is null then return 'none'; end if;
 select bool_or(i.provider='google'),bool_or(i.provider='email') into has_google,has_email from auth.identities i where i.user_id=uid;
 if coalesce(has_google,false) and not coalesce(has_email,false) then return 'google'; end if;
 if confirmed is null then return 'unconfirmed'; end if;
 return 'ok';
end $$;
revoke all on function public.fio_account_status(text) from public,anon,authenticated;
grant execute on function public.fio_account_status(text) to service_role;


-- ===== 20261219020000_foto_servico_permissao =====
-- Libera o dono a salvar a foto do servico (faltou na migration de fotos de servico:
-- a tabela usa permissao por coluna e image_path ficou de fora -> "sem permissao").
grant insert(image_path), update(image_path) on public.services to authenticated;

