import {PGlite} from '@electric-sql/pglite';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {readFileSync,readdirSync} from 'node:fs';

const uid=(n:number)=>`60000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const read=(f:string)=>readFileSync(f,'utf8');
let db:PGlite,shop:string,customer:string,service:string;
async function user(n:number){await db.exec(`reset role;set role authenticated;select set_config('request.jwt.claim.sub','${uid(n)}',false)`);}
async function admin(){await db.exec('reset role');}
async function scalar<T=string>(sql:string,args:unknown[]=[]){const r=await db.query<Record<string,T>>(sql,args);return Object.values(r.rows[0])[0];}

beforeAll(async()=>{
 db=new PGlite();
 await db.exec(`create schema auth;create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create table auth.users(id uuid primary key,email text,banned_until timestamptz);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema public,auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;`);
 for(const f of readdirSync('supabase/migrations').sort())await db.exec(readFileSync(`supabase/migrations/${f}`,'utf8'));
 await db.query("insert into auth.users(id,email) select u,'u'||right(u::text,1)||'@x.com' from unnest($1::uuid[]) u",[[1,2,3].map(uid)]);
 await user(1);shop=await scalar("select public.create_barbershop('Exclusao','exclusao-teste','Dono')");
 await admin();
 service=await scalar("insert into public.services(barbershop_id,name,duration_minutes,price_cents) values($1,'Corte',30,4000) returning id",[shop]);
 await db.query('delete from public.business_hours where barbershop_id=$1',[shop]);
 await db.query("insert into public.business_hours(barbershop_id,weekday,opens_at,closes_at) select $1,d,'00:00','23:59' from generate_series(0,6) d",[shop]);
 await db.query("insert into public.memberships(barbershop_id,user_id,role,display_name,active) values($1,$2,'BARBER','Barbeiro',true)",[shop,uid(3)]);
 await user(2);await db.query("select public.join_barbershop('exclusao-teste','Maria Cliente')");
 await admin();customer=await scalar('select id from public.customers where user_id=$1',[uid(2)]);
},60_000);
afterAll(async()=>{await db?.close();});

describe('excluir conta',()=>{
 it('barbeiro com horario marcado precisa falar com o dono antes',async()=>{
  await user(2);await db.query("select public.book_appointment($1,$2,$3,$4,date_trunc('hour',now()+interval '30 hours'),false)",[shop,customer,uid(3),service]);
  await user(3);await expect(db.query("select public.fio_request_account_deletion($1,'')",[shop])).rejects.toThrow('HAS_FUTURE_APPOINTMENTS');
 });
 it('cliente e apagado na hora: dados pessoais somem e o horario futuro e cancelado',async()=>{
  await user(2);expect(await scalar("select public.fio_request_account_deletion($1,'')",[shop])).toBe('deleted');
  await admin();
  expect(await scalar('select name from public.customers where id=$1',[customer])).toBe('Cliente removido');
  expect(await scalar('select user_id from public.customers where id=$1',[customer])).toBeNull();
  expect(await scalar("select count(*)::int from public.appointments where client_id=$1 and status='scheduled' or (client_id=$1 and status='confirmed')",[customer])).toBe(0);
  expect(await scalar('select email from auth.users where id=$1',[uid(2)])).toContain('@fio.invalid');
 });
 it('dono vira pedido para a plataforma e continua com acesso ate ser processado',async()=>{
  await user(1);expect(await scalar("select public.fio_request_account_deletion($1,'fechei')",[shop])).toBe('requested');
  await admin();
  expect(await scalar("select count(*)::int from public.platform_alerts where type='account_deletion' and status='open'")).toBe(1);
  expect(await scalar('select email from auth.users where id=$1',[uid(1)])).toBe('u1@x.com');
 });
 it('quem nao esta logado nao chama',async()=>{
  await db.exec('reset role;set role anon');
  await expect(db.query("select public.fio_request_account_deletion($1,'')",[shop])).rejects.toThrow();
  await admin();
 });
});

describe('app android e fotos',()=>{
 it('fotos saem leves e funcionam no iPhone (JPEG quando nao ha WebP)',()=>{
  const img=read('src/lib/images.ts');
  expect(img).toContain("if(blob.type!=='image/webp'){type='image/jpeg'");
  expect(img).toContain('maxBytes');
  for(const f of ['src/lib/service-image.ts','src/pages/OwnerOnboarding.tsx','src/pages/Feed.tsx','src/pages/Workspace.tsx'])expect(read(f)).not.toContain("contentType:'image/webp'");
  expect(read('supabase/migrations/20261218020000_imagens_leves.sql')).toContain("array['image/webp','image/jpeg']");
 });
 it('pede os avisos: obrigatorio para equipe, faixa para cliente',()=>{
  const gate=read('src/components/NotificationGate.tsx');
  expect(gate).toContain("const showFull=staff?!cantHere:!snoozed;");
  expect(gate).toContain('className="notify-gate-banner"');
  expect(read('src/App.tsx')).toContain('{!demo&&<NotificationGate {...props}/>}');
 });
 it('pagina publica de exclusao e link do app android',()=>{
  const v=JSON.parse(read('vercel.json')) as {rewrites:{source:string;destination:string}[]};
  expect(v.rewrites).toContainEqual({source:'/excluir-conta',destination:'/index.html'});
  const links=JSON.parse(read('public/.well-known/assetlinks.json'));
  expect(links[0].target.package_name).toBe('com.usefio.app');
  expect(read('src/App.tsx')).toContain("isAndroidApp()?<AndroidPlanNotice");
 });
});
