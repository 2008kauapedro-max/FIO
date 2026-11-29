import {readFileSync} from 'node:fs';
import {describe,expect,it,vi} from 'vitest';
import {customerCapacity,fullShopContacts,CUSTOMER_CAPS} from '../server/customer-capacity';

type Rows=Record<string,unknown[]>;
function fakeDb({plan,count,shop,members}:{plan:string;count:number;shop?:Record<string,unknown>|null;members?:unknown[]}){
 const builder=(table:string)=>{
  const q:any={};
  for(const m of ['select','eq','in'])q[m]=vi.fn(()=>q);
  q.maybeSingle=vi.fn(async()=>({data:shop??null,error:null}));
  q.then=(resolve:(v:unknown)=>void)=>resolve(table==='customers'?{count,error:null}:{data:members??[],error:null});
  return q;
 };
 return {rpc:vi.fn(async()=>({data:plan,error:null})),from:vi.fn(builder)} as any;
}

describe('limite de clientes',()=>{
 it('usa os mesmos limites do banco',()=>{
  const sql=readFileSync('supabase/migrations/20261004143000_solo_premium_client_mvp.sql','utf8');
  const block=sql.slice(sql.indexOf("elsif tg_table_name='customers'"),sql.indexOf("elsif tg_table_name='subscription_plans'"));
  for(const [plan,cap] of Object.entries(CUSTOMER_CAPS))expect(block).toContain(`when '${plan}' then ${cap===null?'null':cap}`);
 });
 it('avisa o dono a partir de 90% (450 de 500 no PRO)',async()=>{
  expect((await customerCapacity(fakeDb({plan:'PRO',count:449}),'s')).warning).toBe(false);
  const near=await customerCapacity(fakeDb({plan:'PRO',count:450}),'s');
  expect(near).toMatchObject({used:450,cap:500,warning:true,full:false});
  expect((await customerCapacity(fakeDb({plan:'PRO',count:500}),'s')).full).toBe(true);
  expect((await customerCapacity(fakeDb({plan:'SOLO_PREMIUM',count:99999}),'s')).warning).toBe(false);
 });
 it('so mostra contatos quando a barbearia esta lotada',async()=>{
  const shop={id:'s',name:'Barbearia X',public_title:null,whatsapp:'(61) 99999-0000'};
  await expect(fullShopContacts(fakeDb({plan:'PRO',count:10,shop}),'barbearia-x')).rejects.toMatchObject({code:'SHOP_NOT_FULL'});
  const r=await fullShopContacts(fakeDb({plan:'PRO',count:500,shop,members:[
   {role:'OWNER',display_name:'Dono',phone:'61999990000'},
   {role:'BARBER',display_name:'Joao',phone:'(61) 98888-1111'},
   {role:'BARBER',display_name:'Sem numero',phone:null}
  ]}),'barbearia-x');
  expect(r.owner).toMatchObject({name:'Dono',phone:'61999990000'});
  expect(r.team).toEqual([{name:'Joao',phone:'61988881111',role:'BARBER'}]);
 });
 it('sem numero do dono, a lista da equipe aparece direto',async()=>{
  const r=await fullShopContacts(fakeDb({plan:'PRO',count:500,shop:{id:'s',name:'X',whatsapp:null},members:[{role:'OWNER',display_name:'Dono',phone:null},{role:'BARBER',display_name:'Ana',phone:'61977772222'}]}),'x');
  expect(r.owner).toBeNull();
  expect(r.team).toHaveLength(1);
 });
});

describe('mensagem para o cliente',()=>{
 const app=readFileSync('server/app.ts','utf8');
 const auth=readFileSync('src/pages/Auth.tsx','utf8');
 const notice=readFileSync('src/components/ShopFullNotice.tsx','utf8');
 it('cliente nunca ve a mensagem de plano ao entrar',()=>{
  expect(app).toContain("if(v.mode==='join'&&result.error?.message?.includes('PLAN_CAPACITY'))throw new ApiError(409,'SHOP_FULL','Essa barbearia não está aceitando novos cadastros no momento. Fale com ela.')");
  expect(auth).toContain("e.code==='SHOP_FULL'");
  expect(auth).toContain('<ShopFullNotice slug={slug}/>');
 });
 it('leva ao WhatsApp do dono e mostra a equipe se nao conseguir',()=>{
  expect(notice).toContain("'https://wa.me/'");
  expect(notice).toContain("t('shopFull.cantReach')");
  expect(notice).toContain("t('shopFull.ownerMissing')");
 });
 it('contatos exigem login e tem limite de pedidos',()=>{
  expect(app).toContain("app.post('/api/onboarding/shop-contacts',rateLimitByUser('shop-contacts',600_000,10)");
  expect(app.indexOf("app.post('/api/onboarding/shop-contacts'")).toBeGreaterThan(app.indexOf("app.use('/api',async(req,res,next)=>{res.locals.auth=await authenticator(req)"));
 });
});
