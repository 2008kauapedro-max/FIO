-- ATUALIZACAO 18/12: copie TUDO (Ctrl+A, Ctrl+C), cole no SQL Editor do Supabase e clique em Run.

-- ===== 20261218010000_compromisso_e_retorno =====
-- Compromisso do cliente: confirmacao de presenca, prazo de cancelamento por barbearia,
-- bloqueio por faltas sem aviso, avisos detalhados e lembrete "ta na hora do corte".

alter table public.barbershops
 add column if not exists booking_cancel_hours integer not null default 2,
 add column if not exists no_show_limit integer not null default 2,
 add column if not exists return_reminders boolean not null default true;
alter table public.barbershops drop constraint if exists barbershops_booking_cancel_hours_check;
alter table public.barbershops add constraint barbershops_booking_cancel_hours_check check (booking_cancel_hours between 1 and 48);
alter table public.barbershops drop constraint if exists barbershops_no_show_limit_check;
alter table public.barbershops add constraint barbershops_no_show_limit_check check (no_show_limit between 0 and 10);

alter table public.appointments
 add column if not exists client_confirmed_at timestamptz,
 add column if not exists cancelled_by_role text;

alter table public.customers
 add column if not exists no_show_forgiven_at timestamptz,
 add column if not exists return_notified_for timestamptz;

-- Faltas sem aviso que ainda contam (ultimos 90 dias, depois do ultimo perdao do dono).
create or replace function public.fio_customer_no_shows(p_shop uuid,p_customer uuid)
returns integer
language sql
stable
security definer
set search_path=''
as $$
 select count(*)::integer
 from public.appointments a
 join public.customers c on c.id=a.client_id and c.barbershop_id=a.barbershop_id
 where a.barbershop_id=p_shop
  and a.client_id=p_customer
  and a.status='no_show'
  and a.starts_at>now()-interval '90 days'
  and a.starts_at>coalesce(c.no_show_forgiven_at,'-infinity'::timestamptz)
$$;
revoke all on function public.fio_customer_no_shows(uuid,uuid) from public,anon,authenticated;

-- Cliente com faltas demais nao agenda sozinho pelo app (o dono ou o barbeiro ainda podem marcar).
create or replace function fio_private.enforce_no_show_limit()
returns trigger
language plpgsql
security definer
set search_path=''
as $$
declare
 lim integer;
begin
 if public.member_role(new.barbershop_id) is distinct from 'CLIENT' then
  return new;
 end if;
 select b.no_show_limit into lim from public.barbershops b where b.id=new.barbershop_id;
 if coalesce(lim,0)>0 and public.fio_customer_no_shows(new.barbershop_id,new.client_id)>=lim then
  raise exception 'NO_SHOW_BLOCKED';
 end if;
 return new;
end $$;
revoke all on function fio_private.enforce_no_show_limit() from public,anon,authenticated;
drop trigger if exists appointments_no_show_limit on public.appointments;
create trigger appointments_no_show_limit before insert on public.appointments
 for each row execute function fio_private.enforce_no_show_limit();

-- O cliente confirma que vai (ate 48h antes do horario).
create or replace function public.client_confirm_appointment(p_shop uuid,p_id uuid)
returns void
language plpgsql
security definer
set search_path=''
as $$
declare
 a public.appointments;
begin
 if public.member_role(p_shop) is distinct from 'CLIENT' then
  raise exception 'FORBIDDEN';
 end if;
 select * into a from public.appointments where barbershop_id=p_shop and id=p_id for update;
 if a.id is null or not public.owns_customer(p_shop,a.client_id) then
  raise exception 'FORBIDDEN';
 end if;
 if a.status not in ('scheduled','confirmed') or a.starts_at<=now() then
  raise exception 'INVALID_TRANSITION';
 end if;
 if a.starts_at>now()+interval '48 hours' then
  raise exception 'CONFIRM_TOO_EARLY';
 end if;
 if a.client_confirmed_at is not null then
  return;
 end if;
 update public.appointments
  set client_confirmed_at=now(),status='confirmed'
  where id=p_id;
 if a.status='confirmed' then
  -- O status nao muda, entao o aviso ao barbeiro sai aqui.
  insert into public.notifications(barbershop_id,user_id,title,body,appointment_id)
  select p_shop,m.user_id,'Atualização na agenda',
   coalesce((select nullif(trim(c.name),'') from public.customers c where c.id=a.client_id),'O cliente')
   ||' confirmou presença para '
   ||to_char(a.starts_at at time zone coalesce((select b.timezone from public.barbershops b where b.id=p_shop),'America/Sao_Paulo'),'DD/MM "às" HH24:MI')||'.',
   p_id
  from public.memberships m
  where m.barbershop_id=p_shop and m.active and (m.role='OWNER' or m.user_id=a.barber_id);
  insert into public.notifications(barbershop_id,user_id,title,body,appointment_id)
  values(p_shop,auth.uid(),'Presença confirmada',
   'Combinado! Seu horário de '
   ||to_char(a.starts_at at time zone coalesce((select b.timezone from public.barbershops b where b.id=p_shop),'America/Sao_Paulo'),'DD/MM "às" HH24:MI')
   ||' está confirmado. Se tiver um imprevisto, cancele pelo app para liberar a vaga.',p_id);
 end if;
 insert into public.audit_events(barbershop_id,actor_id,action,target_id)
 values(p_shop,auth.uid(),'appointment.client_confirmed',p_id);
end $$;
revoke all on function public.client_confirm_appointment(uuid,uuid) from public,anon;
grant execute on function public.client_confirm_appointment(uuid,uuid) to authenticated;

-- Regras definidas pelo dono.
create or replace function public.fio_set_booking_rules(p_shop uuid,p_cancel_hours integer,p_no_show_limit integer,p_return_reminders boolean)
returns void
language plpgsql
security definer
set search_path=''
as $$
begin
 if public.member_role(p_shop) is distinct from 'OWNER' then
  raise exception 'FORBIDDEN';
 end if;
 if p_cancel_hours not between 1 and 48 or p_no_show_limit not between 0 and 10 or p_return_reminders is null then
  raise exception 'INVALID_DATA' using errcode='22023';
 end if;
 update public.barbershops
  set booking_cancel_hours=p_cancel_hours,no_show_limit=p_no_show_limit,return_reminders=p_return_reminders
  where id=p_shop;
end $$;
revoke all on function public.fio_set_booking_rules(uuid,integer,integer,boolean) from public,anon;
grant execute on function public.fio_set_booking_rules(uuid,integer,integer,boolean) to authenticated;

-- Clientes bloqueados por faltas (so o dono ve) e o perdao.
create or replace function public.fio_no_show_blocked(p_shop uuid)
returns table(customer_id uuid,name text,no_shows integer,last_no_show timestamptz)
language plpgsql
stable
security definer
set search_path=''
as $$
declare lim integer;
begin
 if public.member_role(p_shop) is distinct from 'OWNER' then
  raise exception 'FORBIDDEN';
 end if;
 select b.no_show_limit into lim from public.barbershops b where b.id=p_shop;
 return query
  select c.id,c.name,x.n,x.last_at
  from public.customers c
  cross join lateral (
   select count(*)::integer as n,max(a.starts_at) as last_at
   from public.appointments a
   where a.barbershop_id=p_shop and a.client_id=c.id and a.status='no_show'
    and a.starts_at>now()-interval '90 days'
    and a.starts_at>coalesce(c.no_show_forgiven_at,'-infinity'::timestamptz)
  ) x
  where c.barbershop_id=p_shop and coalesce(lim,0)>0 and x.n>=lim
  order by x.last_at desc
  limit 200;
end $$;
revoke all on function public.fio_no_show_blocked(uuid) from public,anon;
grant execute on function public.fio_no_show_blocked(uuid) to authenticated;

create or replace function public.fio_forgive_no_shows(p_shop uuid,p_customer uuid)
returns void
language plpgsql
security definer
set search_path=''
as $$
begin
 if public.member_role(p_shop) is distinct from 'OWNER' then
  raise exception 'FORBIDDEN';
 end if;
 update public.customers set no_show_forgiven_at=now() where id=p_customer and barbershop_id=p_shop;
 if not found then
  raise exception 'FORBIDDEN';
 end if;
 insert into public.audit_events(barbershop_id,actor_id,action,target_id)
 values(p_shop,auth.uid(),'customer.no_show_forgiven',p_customer);
end $$;
revoke all on function public.fio_forgive_no_shows(uuid,uuid) from public,anon;
grant execute on function public.fio_forgive_no_shows(uuid,uuid) to authenticated;

-- "Ta na hora do corte": avisa o cliente quando passa o intervalo de costume dele.
create or replace function public.enqueue_return_reminders()
returns integer
language plpgsql
security definer
set search_path=''
as $$
declare
 total integer:=0;
begin
 with history as (
  select a.barbershop_id,a.client_id,
   count(*) as n,
   min(a.starts_at) as first_at,
   max(a.starts_at) as last_at
  from public.appointments a
  where a.status='completed' and a.starts_at>now()-interval '365 days'
  group by a.barbershop_id,a.client_id
  having count(*)>=2
 ), due as (
  select h.*,c.user_id,
   (select a.id from public.appointments a where a.barbershop_id=h.barbershop_id and a.client_id=h.client_id and a.status='completed' and a.starts_at=h.last_at limit 1) as last_id,
   greatest(interval '7 days',least(interval '60 days',(h.last_at-h.first_at)/(h.n-1))) as gap
  from history h
  join public.customers c on c.id=h.client_id and c.barbershop_id=h.barbershop_id and c.user_id is not null
  join public.barbershops b on b.id=h.barbershop_id and b.return_reminders
  join public.memberships m on m.barbershop_id=h.barbershop_id and m.user_id=c.user_id and m.active and m.role='CLIENT'
  where c.return_notified_for is distinct from h.last_at
 ), ready as (
  select d.* from due d
  where now()>=d.last_at+d.gap
   and now()<d.last_at+d.gap+interval '30 days'
   and not exists(
    select 1 from public.appointments f
    where f.barbershop_id=d.barbershop_id and f.client_id=d.client_id
     and f.status in ('scheduled','confirmed','in_service') and f.starts_at>now()-interval '1 hour'
   )
  limit 200
 ), marked as (
  update public.customers c set return_notified_for=r.last_at
  from ready r where c.id=r.client_id and c.barbershop_id=r.barbershop_id
  returning r.barbershop_id,r.user_id,r.last_id,r.last_at
 ), noted as (
  insert into public.notifications(barbershop_id,user_id,title,body,appointment_id)
  select barbershop_id,user_id,'Tá na hora do corte','Já passou o tempo do seu último corte. Toque para agendar de novo com o mesmo profissional.',last_id
  from marked
  returning 1
 )
 insert into fio_private.appointment_push_queue(barbershop_id,appointment_id,user_id,kind,version)
 select barbershop_id,last_id,user_id,'return',last_at from marked
 on conflict do nothing;
 get diagnostics total=row_count;
 return total;
end $$;
revoke all on function public.enqueue_return_reminders() from public,anon,authenticated;
grant execute on function public.enqueue_return_reminders() to service_role;

create or replace function public.transition_appointment(
 p_shop uuid,
 p_id uuid,
 p_status text
)
returns void
language plpgsql
security definer
set search_path=''
as $$
declare
 a public.appointments;
 r text;
 sub public.client_subscriptions;
begin

 r:=public.member_role(p_shop);

 select *
 into a
 from public.appointments
 where
  barbershop_id=p_shop
  and id=p_id
 for update;

 if
  a.id is null
  or r is null
  or (
   r='BARBER'
   and a.barber_id<>auth.uid()
  )
  or (
   r='CLIENT'
   and (
    not public.owns_customer(
     p_shop,
     a.client_id
    )
    or p_status<>'cancelled'
   )
  )
 then
  raise exception 'FORBIDDEN';
 end if;

 if
  r='CLIENT'
  and a.starts_at<
   now()+make_interval(hours=>coalesce((select b.booking_cancel_hours from public.barbershops b where b.id=p_shop),2))
 then
  raise exception 'CANCELLATION_WINDOW';
 end if;

 if
  p_status='cancelled'
  and a.status in (
   'scheduled',
   'confirmed'
  )
 then

  update public.appointments
  set
   status='cancelled',
   cancelled_at=now(),
   cancelled_by_role=r
  where id=p_id;

 elsif
  p_status='confirmed'
  and a.status='scheduled'
  and r in ('OWNER','BARBER')
 then

  update public.appointments
  set status='confirmed'
  where id=p_id;

 elsif
  p_status='in_service'
  and a.status in (
   'scheduled',
   'confirmed'
  )
  and r in ('OWNER','BARBER')
 then

  if
   a.starts_at>
   now()+interval '30 minutes'
  then
   raise exception 'TOO_EARLY';
  end if;

  update public.appointments
  set status='in_service'
  where id=p_id;

 elsif
  p_status='completed'
  and a.status in (
   'scheduled',
   'confirmed',
   'in_service'
  )
  and r in ('OWNER','BARBER')
 then

  if a.starts_at>now() then
   raise exception 'TOO_EARLY';
  end if;

  if a.subscription_id is not null then

   select *
   into sub
   from public.client_subscriptions
   where
    id=a.subscription_id
    and barbershop_id=p_shop
   for update;

   if
    sub.id is null
    or sub.status<>'active'
    or sub.expires_at<a.starts_at
    or sub.remaining_cuts<=0
   then
    raise exception 'SUBSCRIPTION_UNAVAILABLE';
   end if;

   insert into public.subscription_usage(
    barbershop_id,
    subscription_id,
    appointment_id
   )
   values(
    p_shop,
    sub.id,
    p_id
   )
   on conflict(appointment_id)
   do nothing;

   if found then

    update public.client_subscriptions
    set
     remaining_cuts=
      remaining_cuts-1
    where id=sub.id;

   end if;

  end if;

  update public.appointments
  set
   status='completed',
   completed_at=now()
  where id=p_id;

 elsif
  p_status='no_show'
  and a.status in (
   'scheduled',
   'confirmed'
  )
  and r in ('OWNER','BARBER')
 then

  if a.starts_at>now() then
   raise exception 'TOO_EARLY';
  end if;

  update public.appointments
  set status='no_show'
  where id=p_id;

 else

  raise exception 'INVALID_TRANSITION';

 end if;

 insert into public.audit_events(
  barbershop_id,
  actor_id,
  action,
  target_id
 )
 values(
  p_shop,
  auth.uid(),
  'appointment.'||p_status,
  p_id
 );

end $$;

create or replace function public.reschedule_appointment(
 p_shop uuid,
 p_id uuid,
 p_start timestamptz
)
returns void
language plpgsql
security definer
set search_path=''
as $function$
declare
 a public.appointments;
 r text;
 duration int;
 zone text;
 local_day date;
begin

 r:=public.member_role(p_shop);

 if r is null then
  raise exception 'FORBIDDEN';
 end if;

 perform pg_advisory_xact_lock(
  hashtextextended(
   'booking:'||p_shop::text,
   0
  )
 );

 select *
 into a
 from public.appointments
 where
  id=p_id
  and barbershop_id=p_shop
 for update;

 if
  a.id is null
  or (
   r='CLIENT'
   and not public.owns_customer(
    p_shop,
    a.client_id
   )
  )
  or (
   r='BARBER'
   and a.barber_id<>auth.uid()
  )
 then
  raise exception 'FORBIDDEN';
 end if;

 if
  a.status not in (
   'scheduled',
   'confirmed'
  )
 then
  raise exception 'INVALID_TRANSITION';
 end if;

 if
  r='CLIENT'
  and a.starts_at<now()+make_interval(hours=>coalesce((select b.booking_cancel_hours from public.barbershops b where b.id=p_shop),2))
 then
  raise exception 'CANCELLATION_WINDOW';
 end if;

 if
  p_start<=now()
  or p_start>now()+interval '60 days'
 then
  raise exception 'INVALID_TIME';
 end if;

 select b.timezone
 into zone
 from public.barbershops b
 where b.id=p_shop;

 if zone is null then
  raise exception 'INVALID_SHOP';
 end if;

 select s.duration_minutes
 into duration
 from public.services s
 where
  s.id=a.service_id
  and s.barbershop_id=p_shop
  and s.active;

 if duration is null then
  raise exception 'INVALID_SERVICE';
 end if;

 local_day:=
  (p_start at time zone zone)::date;

 if not exists(
  select 1

  from public.business_hours h

  cross join lateral generate_series(
   (local_day+h.opens_at) at time zone zone,
   (
    (local_day+h.closes_at) at time zone zone
   )-
   make_interval(mins=>duration),
   interval '20 minutes'
  ) candidate(slot)

  where
   h.barbershop_id=p_shop
   and h.weekday=extract(dow from local_day)
   and candidate.slot=p_start
 )
 then
  raise exception 'SLOT_UNAVAILABLE';
 end if;

 if not fio_private.slot_fits(
  p_shop,
  a.barber_id,
  a.service_id,
  p_start,
  a.id
 )
 then
  raise exception 'SLOT_UNAVAILABLE';
 end if;

 if exists(
  select 1

  from public.appointments x

  where
   x.barbershop_id=p_shop
   and x.client_id=a.client_id
   and x.id<>a.id
   and x.status not in (
    'cancelled',
    'no_show'
   )
   and x.starts_at<
    p_start+
    make_interval(mins=>duration)
   and x.ends_at>p_start
 )
 then
  raise exception 'CLIENT_ALREADY_BOOKED';
 end if;

 if
  a.subscription_id is not null
  and not exists(
   select 1

   from public.client_subscriptions s

   where
    s.id=a.subscription_id
    and s.barbershop_id=p_shop
    and s.status='active'
    and s.expires_at>p_start
    and s.remaining_cuts>0
  )
 then
  raise exception 'NO_ACTIVE_SUBSCRIPTION';
 end if;

 update public.appointments
 set
  starts_at=p_start,
  ends_at=
   p_start+
   make_interval(mins=>duration)
 where id=a.id;

 insert into public.audit_events(
  barbershop_id,
  actor_id,
  action,
  target_id
 )
 values(
  p_shop,
  auth.uid(),
  'appointment.rescheduled',
  a.id
 );

end
$function$;

create or replace function fio_private.appointment_notice()
returns trigger
language plpgsql
security definer
set search_path=''
as $$
declare
  kind text;
  recipient record;
  stamp timestamptz:=clock_timestamp();
  notice_title text;
  notice_body text;
  when_txt text;
  client_txt text;
begin
  if tg_op='INSERT' then kind:='created';
  elsif new.starts_at is distinct from old.starts_at or new.barber_id is distinct from old.barber_id then kind:='rescheduled';
  elsif new.status is distinct from old.status then kind:=new.status;
  else return new;
  end if;

  select to_char(new.starts_at at time zone coalesce(b.timezone,'America/Sao_Paulo'),'DD/MM "às" HH24:MI')
    into when_txt from public.barbershops b where b.id=new.barbershop_id;
  when_txt:=coalesce(when_txt,'');
  select coalesce(nullif(trim(c.name),''),'O cliente') into client_txt
    from public.customers c where c.id=new.client_id and c.barbershop_id=new.barbershop_id;
  client_txt:=coalesce(client_txt,'O cliente');

  for recipient in
    select distinct m.user_id,m.role,coalesce(m.preferred_locale,'pt-BR') as preferred_locale
    from public.memberships m
    where m.barbershop_id=new.barbershop_id
      and m.active
      and (
        m.role='OWNER'
        or m.user_id=new.barber_id
        or (tg_op='UPDATE' and m.user_id=old.barber_id)
        or exists(
          select 1 from public.customers c
          where c.barbershop_id=new.barbershop_id
            and c.id=new.client_id
            and c.user_id=m.user_id
        )
      )
  loop
    notice_title:=case recipient.preferred_locale
      when 'en' then 'Schedule update'
      when 'es' then 'Actualización de agenda'
      when 'fr' then 'Mise à jour du planning'
      when 'de' then 'Terminplan aktualisiert'
      when 'it' then 'Aggiornamento agenda'
      else 'Atualização na agenda'
    end;

    notice_body:=case recipient.preferred_locale
      when 'en' then case kind when 'created' then 'An appointment was created.' when 'rescheduled' then 'An appointment was rescheduled.' when 'cancelled' then 'An appointment was cancelled.' when 'confirmed' then 'An appointment was confirmed.' else 'An appointment status changed.' end
      when 'es' then case kind when 'created' then 'Se creó una cita.' when 'rescheduled' then 'Se reprogramó una cita.' when 'cancelled' then 'Se canceló una cita.' when 'confirmed' then 'Se confirmó una cita.' else 'Cambió el estado de una cita.' end
      when 'fr' then case kind when 'created' then 'Un rendez-vous a été créé.' when 'rescheduled' then 'Un rendez-vous a été reprogrammé.' when 'cancelled' then 'Un rendez-vous a été annulé.' when 'confirmed' then 'Un rendez-vous a été confirmé.' else 'Le statut d’un rendez-vous a changé.' end
      when 'de' then case kind when 'created' then 'Ein Termin wurde erstellt.' when 'rescheduled' then 'Ein Termin wurde verschoben.' when 'cancelled' then 'Ein Termin wurde storniert.' when 'confirmed' then 'Ein Termin wurde bestätigt.' else 'Der Status eines Termins hat sich geändert.' end
      when 'it' then case kind when 'created' then 'È stato creato un appuntamento.' when 'rescheduled' then 'Un appuntamento è stato riprogrammato.' when 'cancelled' then 'Un appuntamento è stato annullato.' when 'confirmed' then 'Un appuntamento è stato confermato.' else 'Lo stato di un appuntamento è cambiato.' end
      else case
        when kind='cancelled' and recipient.role='CLIENT' then format('Seu horário de %s foi cancelado.',when_txt)
        when kind='cancelled' then format('%s cancelou o horário de %s. A vaga foi liberada na agenda.',client_txt,when_txt)
        when kind='confirmed' and recipient.role<>'CLIENT' and new.client_confirmed_at is not null then format('%s confirmou presença para %s.',client_txt,when_txt)
        when kind='confirmed' and recipient.role='CLIENT' then format('Presença confirmada para %s. Se tiver um imprevisto, cancele pelo app para liberar a vaga.',when_txt)
        when kind='no_show' and recipient.role='CLIENT' then format('Você não compareceu ao horário de %s e não cancelou. Faltas sem aviso podem bloquear novos agendamentos.',when_txt)
        when kind='no_show' then format('Falta registrada: %s não compareceu ao horário de %s.',client_txt,when_txt)
        when kind='created' and recipient.role<>'CLIENT' then format('Novo agendamento: %s, %s.',client_txt,when_txt)
        when kind='created' then format('Horário marcado para %s. É um compromisso: se não puder ir, cancele pelo app com antecedência.',when_txt)
        when kind='rescheduled' then format('Agendamento remarcado para %s.',when_txt)
        else 'O status de um atendimento mudou.' end
    end;

    insert into public.notifications(barbershop_id,user_id,title,body,appointment_id)
    values(new.barbershop_id,recipient.user_id,notice_title,notice_body,new.id);

    insert into fio_private.appointment_push_queue(barbershop_id,appointment_id,user_id,kind,version)
    values(new.barbershop_id,new.id,recipient.user_id,kind,stamp)
    on conflict do nothing;
  end loop;
  return new;
end $$;

create or replace function public.claim_appointment_push()
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare result jsonb;
begin
  delete from fio_private.appointment_push_deliveries
   where queue_id in(select id from fio_private.appointment_push_queue where due_at<now()-interval '7 days');
  delete from fio_private.appointment_push_queue where due_at<now()-interval '7 days';

  with added as (
    insert into fio_private.appointment_push_queue(barbershop_id,appointment_id,user_id,kind,version)
    select a.barbershop_id,a.id,m.user_id,'reminder',a.starts_at
    from public.appointments a
    join public.memberships m on m.barbershop_id=a.barbershop_id and m.active
    where a.status in ('scheduled','confirmed')
      and a.starts_at>now()
      and a.starts_at<=now()+interval '24 hours'
      and (
        m.user_id=a.barber_id
        or exists(
          select 1 from public.customers c
          where c.barbershop_id=a.barbershop_id
            and c.id=a.client_id
            and c.user_id=m.user_id
        )
      )
    on conflict do nothing
    returning *
  )
  insert into public.notifications(barbershop_id,user_id,title,body,appointment_id)
  select x.barbershop_id,x.user_id,
    case coalesce(m.preferred_locale,'pt-BR')
      when 'en' then 'Appointment reminder'
      when 'es' then 'Recordatorio de cita'
      when 'fr' then 'Rappel de rendez-vous'
      when 'de' then 'Terminerinnerung'
      when 'it' then 'Promemoria appuntamento'
      else case when m.role='CLIENT' then 'Confirme sua presença' else 'Lembrete de agendamento' end
    end,
    case coalesce(m.preferred_locale,'pt-BR')
      when 'en' then 'You have an appointment in the next 24 hours. Check your schedule.'
      when 'es' then 'Tienes una cita en las próximas 24 horas. Consulta tu agenda.'
      when 'fr' then 'Vous avez un rendez-vous dans les prochaines 24 heures. Consultez votre planning.'
      when 'de' then 'Du hast in den nächsten 24 Stunden einen Termin. Prüfe deinen Terminplan.'
      when 'it' then 'Hai un appuntamento nelle prossime 24 ore. Controlla la tua agenda.'
      else case when m.role='CLIENT' then 'Seu horário é nas próximas 24 horas. Abra o app e confirme que vai. Se não puder ir, cancele para liberar a vaga.' else 'Você tem um horário nas próximas 24 horas. Consulte a agenda.' end
    end,
    x.appointment_id
  from added x
  join public.memberships m on m.barbershop_id=x.barbershop_id and m.user_id=x.user_id;

  insert into fio_private.appointment_push_deliveries(queue_id,device_id)
  select q.id,d.id
  from fio_private.appointment_push_queue q
  join public.appointment_push_devices d on d.barbershop_id=q.barbershop_id and d.user_id=q.user_id and d.enabled
  join public.memberships m on m.barbershop_id=d.barbershop_id and m.user_id=d.user_id and m.active
  join public.appointments a on a.id=q.appointment_id and a.barbershop_id=q.barbershop_id
  where q.due_at<=now() and q.due_at>now()-interval '1 day'
    and ((q.kind='reminder' and d.reminders and a.starts_at=q.version and a.starts_at>now() and a.status in ('scheduled','confirmed')) or (q.kind<>'reminder' and d.changes))
  on conflict do nothing;

  with candidates as (
    select d.queue_id,d.device_id
    from fio_private.appointment_push_deliveries d
    join fio_private.appointment_push_queue q on q.id=d.queue_id
    join public.appointment_push_devices v on v.id=d.device_id and v.enabled
    join public.memberships m on m.barbershop_id=v.barbershop_id and m.user_id=v.user_id and m.active
    join public.appointments a on a.id=q.appointment_id
    where d.attempts<3
      and (d.status in ('pending','failed') or (d.status='sending' and d.claimed_at<now()-interval '5 minutes'))
      and (d.claimed_at is null or d.claimed_at<now()-interval '1 minute')
      and q.due_at>now()-interval '1 day'
      and ((q.kind='reminder' and v.reminders and a.starts_at=q.version and a.starts_at>now() and a.status in ('scheduled','confirmed')) or (q.kind<>'reminder' and v.changes))
    order by q.due_at
    limit 100
    for update of d skip locked
  ), claimed as (
    update fio_private.appointment_push_deliveries d
       set status='sending',attempts=attempts+1,claimed_at=clock_timestamp()
      from candidates c
     where d.queue_id=c.queue_id and d.device_id=c.device_id
    returning d.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'queueId',c.queue_id,
    'deviceId',c.device_id,
    'endpoint',v.endpoint,
    'keys',v.keys,
    'tag','fio-appointment-'||q.appointment_id::text,
    'url','/'||lower(m.role)||'/agenda?appointment='||q.appointment_id::text||'&shopId='||q.barbershop_id::text,
    'kind',q.kind,
    'locale',coalesce(m.preferred_locale,'pt-BR')
  )),'[]'::jsonb) into result
  from claimed c
  join fio_private.appointment_push_queue q on q.id=c.queue_id
  join public.appointment_push_devices v on v.id=c.device_id
  join public.memberships m on m.user_id=v.user_id and m.barbershop_id=v.barbershop_id;

  return result;
end $$;


-- ===== 20261218020000_imagens_leves =====
-- Fotos mais leves e iPhone funcionando:
-- o app ja comprime tudo no celular (WebP, ou JPEG no iPhone, que nao gera WebP).
-- Aqui o servidor aceita JPEG tambem e recusa arquivo pesado demais.
do $do$
begin
 if to_regclass('storage.buckets') is null then return; end if;
 update storage.buckets set file_size_limit=524288,  allowed_mime_types=array['image/webp','image/jpeg'] where id='profile-avatars';
 update storage.buckets set file_size_limit=1048576, allowed_mime_types=array['image/webp','image/jpeg'] where id='branding-assets';
 update storage.buckets set file_size_limit=1048576, allowed_mime_types=array['image/webp','image/jpeg'] where id='feed-posts';
end
$do$;


-- ===== 20261218030000_exclusao_de_conta =====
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


-- ===== 20261218040000_alarme_de_erros =====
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

