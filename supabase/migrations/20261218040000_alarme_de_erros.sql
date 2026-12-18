-- Alarme de erros: quando a tela de alguem quebra, vira alerta no painel da plataforma
-- (e notificacao no celular do admin). Mesmo erro no mesmo dia soma no contador.
create or replace function public.fio_report_client_error(p_message text,p_where text,p_role text default '') returns void
language plpgsql security definer set search_path='' as $$
declare msg text:=left(regexp_replace(coalesce(p_message,''),'\s+',' ','g'),300);
 lugar text:=left(regexp_replace(coalesce(p_where,''),'[0-9a-f]{8}-[0-9a-f-]{27}','…','gi'),120);
 k text;
begin
 if length(msg)<3 then return; end if;
 k:='client-error:'||md5(msg||'|'||lugar)||':'||to_char(now() at time zone 'America/Sao_Paulo','YYYY-MM-DD');
 insert into public.platform_alerts(type,severity,title,description,entity_type,dedup_key,metadata)
  values('client_error','warning','Erro na tela: '||coalesce(nullif(lugar,''),'app'),msg,'screen',k,
   jsonb_build_object('count',1,'where',lugar,'role',left(coalesce(p_role,''),20)))
 on conflict(dedup_key) do update set
  metadata=jsonb_set(public.platform_alerts.metadata,'{count}',to_jsonb(coalesce((public.platform_alerts.metadata->>'count')::int,1)+1)),
  severity=case when coalesce((public.platform_alerts.metadata->>'count')::int,1)+1>=5 then 'critical' else public.platform_alerts.severity end,
  title=case when coalesce((public.platform_alerts.metadata->>'count')::int,1)+1>=5 then 'Erro repetido (5+ vezes): '||coalesce(nullif(lugar,''),'app') else public.platform_alerts.title end,
  status='open',updated_at=now();
end $$;
revoke all on function public.fio_report_client_error(text,text,text) from public,anon,authenticated;
grant execute on function public.fio_report_client_error(text,text,text) to service_role;
