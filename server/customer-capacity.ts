import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from './errors.js';

// Mesmos limites de clientes do gatilho fio_private.enforce_plan_capacity.
export const CUSTOMER_CAPS:Record<string,number|null>={FREE:85,SOLO:500,SOLO_PREMIUM:null,PRO:500,PLUS:3000,PREMIUM:2000};
export const CAPACITY_WARNING_RATIO=0.9;

export async function customerCapacity(db:SupabaseClient,shopId:string){
 const [plan,count]=await Promise.all([
  db.rpc('effective_fio_plan',{p_shop:shopId}),
  db.from('customers').select('id',{count:'exact',head:true}).eq('barbershop_id',shopId)
 ]);
 if(plan.error||count.error)throw new ApiError(503,'DATABASE_UNAVAILABLE','Não foi possível acessar os dados. Tente novamente.');
 const name=String(plan.data??'FREE');
 const cap=name in CUSTOMER_CAPS?CUSTOMER_CAPS[name]:null;
 const used=count.count??0;
 return {plan:name,used,cap,warning:cap!==null&&used>=Math.ceil(cap*CAPACITY_WARNING_RATIO),full:cap!==null&&used>=cap};
}

type Contact={name:string;phone:string;role:'OWNER'|'BARBER'};
const digits=(value:unknown)=>String(value??'').replace(/\D/g,'');

// Contatos mostrados apenas para quem tentou entrar numa barbearia lotada.
export async function fullShopContacts(db:SupabaseClient,slug:string){
 const shop=await db.from('barbershops').select('id,name,public_title,whatsapp').eq('slug',slug).maybeSingle();
 if(shop.error)throw new ApiError(503,'DATABASE_UNAVAILABLE','Não foi possível acessar os dados. Tente novamente.');
 if(!shop.data)throw new ApiError(404,'SHOP_NOT_FOUND','Barbearia não encontrada.');
 const capacity=await customerCapacity(db,String(shop.data.id));
 if(!capacity.full)throw new ApiError(409,'SHOP_NOT_FULL','Esta barbearia está aceitando cadastros. Tente entrar novamente.');
 const members=await db.from('memberships').select('role,display_name,phone').eq('barbershop_id',shop.data.id).eq('active',true).in('role',['OWNER','BARBER']);
 if(members.error)throw new ApiError(503,'DATABASE_UNAVAILABLE','Não foi possível acessar os dados. Tente novamente.');
 const rows=(members.data??[]) as {role:'OWNER'|'BARBER';display_name:string;phone:string|null}[];
 const ownerRow=rows.find(r=>r.role==='OWNER');
 const ownerPhone=digits(shop.data.whatsapp)||digits(ownerRow?.phone);
 const owner:Contact|null=ownerPhone.length>=10?{name:ownerRow?.display_name||String(shop.data.public_title||shop.data.name),phone:ownerPhone,role:'OWNER'}:null;
 const team:Contact[]=rows
  .filter(r=>r.role==='BARBER'&&digits(r.phone).length>=10&&digits(r.phone)!==ownerPhone)
  .map(r=>({name:r.display_name,phone:digits(r.phone),role:'BARBER'}));
 return {shopName:String(shop.data.public_title||shop.data.name),owner,team};
}
