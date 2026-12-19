import {PGlite} from '@electric-sql/pglite';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {readFileSync,readdirSync} from 'node:fs';
import {appointmentLink} from '../src/lib/appointment-link';

const uid=(n:number)=>`50000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
let db:PGlite,shop:string,customer:string,service:string;
async function user(n:number){await db.exec(`reset role;set role authenticated;select set_config('request.jwt.claim.sub','${uid(n)}',false)`);}
async function admin(){await db.exec('reset role');}
async function scalar<T=string>(sql:string,args:unknown[]=[]){const r=await db.query<Record<string,T>>(sql,args);return Object.values(r.rows[0])[0];}
async function fails(sql:string,args:unknown[],code:string){await expect(db.query(sql,args)).rejects.toThrow(code);}

beforeAll(async()=>{
 db=new PGlite();
 await db.exec(`create schema auth;create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema public,auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;`);
 for(const f of readdirSync('supabase/migrations').sort())await db.exec(readFileSync(`supabase/migrations/${f}`,'utf8'));
 await db.query('insert into auth.users select unnest($1::uuid[])',[[1,2].map(uid)]);
 await user(1);shop=await scalar("select public.create_barbershop('Compromisso','compromisso','Dono')");
 await admin();
 service=await scalar("insert into public.services(barbershop_id,name,duration_minutes,price_cents) values($1,'Corte',30,4000) returning id",[shop]);
 await db.query("delete from public.business_hours where barbershop_id=$1",[shop]);
 await db.query("insert into public.business_hours(barbershop_id,weekday,opens_at,closes_at) select $1,d,'00:00','23:59' from generate_series(0,6) d",[shop]);
 await user(2);await db.query("select public.join_barbershop('compromisso','Joao')");
 await admin();customer=await scalar('select id from public.customers where user_id=$1',[uid(2)]);
},60_000);
afterAll(async()=>{await db?.close();});

const book=(hours:number)=>db.query("select public.book_appointment($1,$2,$3,$4,date_trunc('hour',now()+make_interval(hours=>$5::int)),false) as id",[shop,customer,uid(1),service,hours]);

describe('compromisso do cliente',()=>{
 it('cliente confirma presenca e o barbeiro e avisado com o nome',async()=>{
  await user(2);const id=(await book(26)).rows[0] as {id:string};
  await db.query('select public.client_confirm_appointment($1,$2)',[shop,id.id]);
  await admin();
  expect(await scalar('select client_confirmed_at is not null from public.appointments where id=$1',[id.id])).toBe(true);
  expect(await scalar<number>("select count(*)::int from public.notifications where user_id=$1 and body like 'Joao confirmou presença%'",[uid(1)])).toBe(1);
 });
 it('prazo de cancelamento vem da regra do dono',async()=>{
  await user(1);await db.query('select public.fio_set_booking_rules($1,30,2,true)',[shop]);
  await user(2);const id=await scalar('select id from public.appointments where barbershop_id=$1 limit 1',[shop]);
  await fails("select public.transition_appointment($1,$2,'cancelled')",[shop,id],'CANCELLATION_WINDOW');
  await user(1);await db.query('select public.fio_set_booking_rules($1,2,2,true)',[shop]);
  await user(2);await db.query("select public.transition_appointment($1,$2,'cancelled')",[shop,id]);
  await admin();
  expect(await scalar("select cancelled_by_role from public.appointments where id=$1",[id])).toBe('CLIENT');
  expect(await scalar<number>("select count(*)::int from public.notifications where user_id=$1 and body like 'Joao cancelou o horário%'",[uid(1)])).toBe(1);
 });
 it('cliente nao muda as regras nem ve a lista de bloqueados',async()=>{
  await user(2);
  await fails('select public.fio_set_booking_rules($1,5,0,false)',[shop],'FORBIDDEN');
  await fails('select * from public.fio_no_show_blocked($1)',[shop],'FORBIDDEN');
 });
 it('faltas sem aviso bloqueiam o cliente, mas o dono pode marcar e liberar',async()=>{
  await admin();
  await db.query("insert into public.appointments(barbershop_id,client_id,barber_id,service_id,starts_at,ends_at,status,price_cents) select $1,$2,$3,$4,now()-make_interval(days=>d),now()-make_interval(days=>d)+interval '30 min','no_show',4000 from generate_series(3,4) d",[shop,customer,uid(1),service]);
  await user(2);await fails("select public.book_appointment($1,$2,$3,$4,date_trunc('hour',now()+interval '40 hours'),false)",[shop,customer,uid(1),service],'NO_SHOW_BLOCKED');
  await user(1);
  expect((await db.query('select * from public.fio_no_show_blocked($1)',[shop])).rows).toHaveLength(1);
  await db.query('select public.fio_forgive_no_shows($1,$2)',[shop,customer]);
  await user(2);expect((await book(44)).rows).toHaveLength(1);
 });
 it('ta na hora do corte avisa uma vez so',async()=>{
  await admin();
  await db.query("update public.appointments set status='cancelled' where barbershop_id=$1 and starts_at>now()",[shop]);
  await db.query("insert into public.appointments(barbershop_id,client_id,barber_id,service_id,starts_at,ends_at,status,price_cents) select $1,$2,$3,$4,now()-make_interval(days=>d),now()-make_interval(days=>d)+interval '30 min','completed',4000 from unnest(array[46,31,16]) d",[shop,customer,uid(1),service]);
  await db.exec('set role service_role');
  expect(await scalar<number>('select public.enqueue_return_reminders()')).toBe(1);
  expect(await scalar<number>('select public.enqueue_return_reminders()')).toBe(0);
 });
});

describe('telas',()=>{
 it('aviso do corte abre o agendamento do mesmo corte',()=>{
  const id='00000000-0000-4000-8000-000000000001';
  expect(appointmentLink(`/client/agenda?repetir=${id}&shopId=${id}`)).toBe(`/client/agenda?repetir=${id}&shopId=${id}`);
  expect(appointmentLink(`/owner/agenda?repetir=${id}&shopId=${id}`)).toBeNull();
 });
 it('cliente aceita o compromisso antes de confirmar o horario',()=>{
  const flow=readFileSync('src/components/BookingFlow.tsx','utf8');
  expect(flow).toContain("disabled={busy||!slot||(isClient&&!a&&!committed)}");
  expect(flow).toContain("t('commit.accept',{hours:cancelHours})");
 });
 it('cliente ve confirmar presenca, aviso de falta e repetir corte',()=>{
  const ws=readFileSync('src/pages/Workspace.tsx','utf8');
  expect(ws).toContain('className="ch-confirm"');
  expect(ws).toContain('className="ch-alert"');
  expect(ws).toContain('className="ch-repeat"');
  // Agendar e a primeira coisa da tela, e a regra fica logo abaixo, em destaque.
  expect(ws).toContain('className="primary ch-book"');
  expect(ws).toContain('className="ch-rule"');
  expect(ws).toContain("{section==='rules'&&owner&&<BookingRulesSettings {...p}/>}");
 });
});
