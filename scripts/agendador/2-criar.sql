-- Cria o "despertador" que chama o Fio a cada 5 minutos para mandar lembretes,
-- pedidos de confirmacao e o aviso "Ta na hora do corte".
-- ANTES DE RODAR: troque COLE_AQUI_O_SEGREDO pelo valor de PUSH_DISPATCH_SECRET da Vercel.
-- Nao mande esse valor para ninguem.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname='fio-push-dispatch';

select cron.schedule(
 'fio-push-dispatch',
 '*/5 * * * *',
 $$
 select net.http_post(
  url:='https://usefio.vercel.app/api/internal/push/dispatch',
  headers:=jsonb_build_object('Authorization','Bearer COLE_AQUI_O_SEGREDO','Content-Type','application/json'),
  body:='{}'::jsonb
 );
 $$
);

select jobname, schedule, active from cron.job where jobname='fio-push-dispatch';
