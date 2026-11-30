import {isIP} from 'node:net';
import { createHash,createHmac,randomBytes,timingSafeEqual } from 'node:crypto';
import { createClient,type SupabaseClient } from '@supabase/supabase-js';
import type { Request,Response as ExpressResponse } from 'express';
import { z } from 'zod';
import type { TenantContext } from './context.js';
import {getActiveAnnualBilling} from './fio-annual-billing.js';
import { ApiError,dbError } from './errors.js';
import { FIO_PLAN_CATALOG,type BillingCycle } from '../shared/fio-plans.js';

const BASE='https://api.syncpayments.com.br/api/partner/v1';
const PAID_PLANS=['SOLO','SOLO_PREMIUM','PRO','PREMIUM'] as const;
const CYCLES=['monthly','annual'] as const;
const CYCLE_DAYS:Record<BillingCycle,number>={weekly:7,monthly:30,annual:365};
const BILLING_ADVANCE:Record<BillingCycle,number>={weekly:1,monthly:3,annual:7};
const GRACE_DAYS:Record<BillingCycle,number>={weekly:2,monthly:5,annual:7};
// Prazo de 48h apenas para NOVAS contratações Pix Automático. Preserva contratos legados.
const PIX_AUTO_GRACE_DAYS=2;
// PAN/CVV currently reaches our Express API: this is PCI scope, even without DB storage.
// Require an independent explicit compliance gate; never enable solely via a checkout flag.
export function syncpayCardConfigured(){return process.env.FIO_ENABLE_SYNCPAY_CARD==='true'&&Boolean(process.env.VITE_SYNCPAY_PUBLIC_KEY)&&Boolean(process.env.SYNCPAY_CLIENT_ID&&process.env.SYNCPAY_CLIENT_SECRET);}
// New legacy QR subscriptions are opt-in only. Existing QR subscriptions can still be viewed/cancelled/refunded.
export function syncpayLegacyPixCheckoutConfigured(){return process.env.FIO_ENABLE_LEGACY_PIX_CHECKOUT==='true'&&Boolean(process.env.SYNCPAY_CLIENT_ID&&process.env.SYNCPAY_CLIENT_SECRET);}
export function syncpayPixAutomaticoConfigured(){return process.env.FIO_ENABLE_PIX_AUTOMATICO==='true' && Boolean(process.env.SYNCPAY_CLIENT_ID&&process.env.SYNCPAY_CLIENT_SECRET);}
const MAX_RETRIES=3;
const SUBSCRIPTION_EVENTS=new Set([
 'assinatura_criada','assinatura_ativada','assinatura_em_atraso','assinatura_suspensa',
 'assinatura_cancelada','assinatura_reativada','assinatura_renovada','assinatura_plano_alterado',
 'cobranca_gerada','cobranca_paga','cobranca_falhou','cobranca_retentativa','mandato_ativado','mandato_cancelado'
]);

const subscribeInput=z.object({
 plan:z.enum(PAID_PLANS),cycle:z.enum(CYCLES),document:z.string().trim().min(11).max(24),method:z.enum(['qr_code','pix_automatico','credit_card']).default('qr_code'),cardToken:z.string().max(300).optional(),phone:z.string().regex(/^\d{10,13}$/).optional(),acceptedTerms:z.literal(true)
}).strict();

const planResource=z.object({
 token:z.string().min(8).max(200),name:z.string(),description:z.string().optional().nullable(),amount:z.union([z.string(),z.number()]),
 periodicity_days:z.number().int().positive(),billing_advance_days:z.number().int().nonnegative().optional(),grace_period_days:z.number().int().nonnegative().optional(),
 max_retry_attempts:z.number().int().nonnegative().optional(),billing_method:z.string(),status:z.string(),checkout_url:z.string().url().optional().nullable()
}).passthrough();
const listPlansResponse=z.object({data:z.array(planResource)}).passthrough();
const createPlanResponse=z.object({data:planResource}).passthrough();
const subscriberResource=z.object({
 token:z.string().min(8).max(200),status:z.string().optional(),subscriber_email:z.string().optional().nullable(),
 started_at:z.string().optional().nullable()
}).passthrough();
const listSubscribersResponse=z.object({data:z.array(subscriberResource)}).passthrough();
const transactionResponse=z.object({data:z.object({
 reference_id:z.string().min(8).max(200),status:z.string(),paid_at:z.string().optional().nullable(),transaction_date:z.string().optional().nullable()
}).passthrough()}).passthrough();
const refundResponse=z.object({data:z.object({
 code:z.string().min(4).max(100),status:z.string(),requested_at:z.string().optional().nullable()
}).passthrough()}).passthrough();

const chargeSchema=z.object({
 cycle_number:z.number().int().optional(),amount:z.union([z.string(),z.number()]).optional(),status:z.string().default('pending'),due_date:z.string().optional().nullable(),
 expires_at:z.string().optional().nullable(),paid_at:z.string().optional().nullable(),payment:z.object({pix_code:z.string().optional().nullable(),qr_code:z.string().optional().nullable(),identifier:z.string().optional().nullable()}).passthrough().optional().nullable()
}).passthrough();
const loosePayment=z.object({pix_code:z.string().optional().nullable(),qr_code:z.string().optional().nullable(),identifier:z.string().optional().nullable(),expires_at:z.string().optional().nullable(),status:z.string().optional().nullable(),mandate_id:z.string().optional().nullable(),mandate_status:z.string().optional().nullable()}).passthrough();
const looseSubscription=z.object({
 token:z.string().optional(),subscription_token:z.string().optional(),status:z.string().optional(),subscriber_name:z.string().optional(),subscriber_email:z.string().optional(),
 started_at:z.string().optional().nullable(),next_charge_at:z.string().optional().nullable(),next_billing_at:z.string().optional().nullable(),next_charge_date:z.string().optional().nullable(),
 cancelled_at:z.string().optional().nullable(),plan:z.union([z.string(),z.object({token:z.string().optional(),grace_period_days:z.number().int().nonnegative().optional()}).passthrough()]).optional(),
 plan_token:z.string().optional(),charges:z.array(chargeSchema).optional(),payment:loosePayment.optional().nullable()
}).passthrough();
const enrollResponse=z.object({
 subscription_token:z.string().min(8).max(200),status:z.string(),billing_method:z.string(),payment:z.object({
  pix_code:z.string().min(1).optional().nullable(),qr_code:z.string().optional().nullable(),identifier:z.string().optional().nullable(),expires_at:z.string().optional().nullable(),mandate_id:z.string().optional().nullable(),mandate_status:z.string().optional().nullable(),status:z.string().optional().nullable(),card_brand:z.string().optional().nullable(),card_last4:z.string().optional().nullable()
 }).passthrough().optional().nullable()
}).passthrough();
const webhookEnvelope=z.object({
 event:z.string().min(1).max(80),occurred_at:z.iso.datetime({offset:true}),subscription_token:z.string().min(8).max(200),
 plan_token:z.string().min(8).max(200).optional(),status:z.string().max(80).optional(),next_charge_at:z.iso.datetime({offset:true}).nullable().optional()
}).passthrough();

type Fetcher=typeof fetch;
type PaidPlan=typeof PAID_PLANS[number];
type ProviderStatus='pending_first_payment'|'active'|'overdue'|'suspended'|'cancelled';
type ProviderDetail={planReported:boolean;token:string;status:ProviderStatus;started_at:string|null;next_charge_at:string|null;cancelled_at:string|null;plan:{token:string;grace_period_days:number};charges:z.infer<typeof chargeSchema>[];payment:z.infer<typeof loosePayment>|null};
type PlanMapping={plan_code:PaidPlan;billing_cycle:BillingCycle;amount_cents:number;periodicity_days:number;billing_method:string;provider_plan_token:string;checkout_url:string|null};
type ProviderLink={id:string;barbershop_id:string;provider_subscription_token:string;provider_plan_token:string;plan_code:PaidPlan;billing_cycle:BillingCycle;amount_cents:number;provider_status:ProviderStatus;is_current:boolean;last_event_at:string|null};
type EnrollmentIntent={id:string;state:'creating'|'uncertain';provider_subscription_token:string|null;same_offer:boolean;created:boolean};
type OpenEnrollmentRow={id:string;provider_plan_token:string;plan_code:PaidPlan;billing_cycle:BillingCycle;state:'creating'|'uncertain';provider_subscription_token:string|null;created_at:string;updated_at:string};
const enrollmentIntentSchema=z.object({id:z.uuid(),state:z.enum(['creating','uncertain']),provider_subscription_token:z.string().min(8).max(200).nullable(),same_offer:z.boolean(),created:z.boolean()});

let tokenCache:{value:string;expiresAt:number}|null=null;

class SyncpayHttpError extends Error{
 constructor(readonly status:number,readonly payload:unknown){super(`syncpay_http_${status}`);this.name='SyncpayHttpError';}
}

function adminDb(){
 const url=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!url||!key)throw new ApiError(503,'SETUP_REQUIRED','A configuração segura do servidor ainda não foi concluída.');
 return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
}

function configured(){return Boolean(process.env.SYNCPAY_CLIENT_ID&&process.env.SYNCPAY_CLIENT_SECRET);}
function webhookSecrets(){
 const named=[
  process.env.SYNCPAY_WEBHOOK_SECRET,
  process.env.SYNCPAY_WEBHOOK_SECRET_PREVIOUS,
  process.env.SYNCPAY_WEBHOOK_SECRET_ACTIVATED,
  process.env.SYNCPAY_WEBHOOK_SECRET_OVERDUE,
  process.env.SYNCPAY_WEBHOOK_SECRET_SUSPENDED,
  process.env.SYNCPAY_WEBHOOK_SECRET_CANCELLED,
  process.env.SYNCPAY_WEBHOOK_SECRET_REACTIVATED,
  process.env.SYNCPAY_WEBHOOK_SECRET_RENEWED
 ];
 const packed=(process.env.SYNCPAY_WEBHOOK_SECRETS??'').split(/[\n,;]/);
 return [...new Set([...named,...packed].map(x=>x?.trim()).filter((x):x is string=>Boolean(x&&x.length>=8)))].slice(0,20);
}
function digits(value:string){return value.replace(/\D/g,'');}
function safeEqual(a:string,b:string){const aa=Buffer.from(a),bb=Buffer.from(b);return aa.length===bb.length&&timingSafeEqual(aa,bb);}
function cents(value:string|number){const n=typeof value==='number'?value:Number(value);return Number.isFinite(n)?Math.round(n*100):-1;}
function brl(centsValue:number){return (centsValue/100).toFixed(2);}
function iso(value:string|null|undefined){if(!value)return null;const d=new Date(value);return Number.isNaN(d.getTime())?null:d.toISOString();}

function validCpf(value:string){
 if(value.length!==11||/^(\d)\1+$/.test(value))return false;
 const calc=(len:number)=>{let sum=0;for(let i=0;i<len;i++)sum+=Number(value[i])*(len+1-i);const r=(sum*10)%11;return r===10?0:r;};
 return calc(9)===Number(value[9])&&calc(10)===Number(value[10]);
}
function validCnpj(value:string){
 if(value.length!==14||/^(\d)\1+$/.test(value))return false;
 const calc=(base:string,weights:number[])=>{const sum=base.split('').reduce((acc,n,i)=>acc+Number(n)*weights[i],0);const r=sum%11;return r<2?0:11-r;};
 const d1=calc(value.slice(0,12),[5,4,3,2,9,8,7,6,5,4,3,2]);
 const d2=calc(value.slice(0,12)+d1,[6,5,4,3,2,9,8,7,6,5,4,3,2]);
 return d1===Number(value[12])&&d2===Number(value[13]);
}
function validDocument(value:string){return validCpf(value)||validCnpj(value);}

function planConfig(plan:PaidPlan,cycle:BillingCycle){
 const definition=FIO_PLAN_CATALOG.find(item=>item.code===plan);
 const amount=definition?.prices[cycle];
 if(!definition||definition.proposal||amount==null||amount<=0)throw new ApiError(400,'INVALID_PLAN','Escolha um plano pago válido.');
 return {plan,cycle,amountCents:amount,periodicityDays:CYCLE_DAYS[cycle],name:`${definition.name} · ${cycle==='weekly'?'Semanal':cycle==='monthly'?'Mensal':'Anual'} · v1 · ${amount}`};
}

async function parseJson(response:globalThis.Response){
 const text=await response.text();
 if(!text)return {};
 try{return JSON.parse(text) as unknown;}catch{return {message:'invalid_json'};}
}

function providerParse<T>(schema:z.ZodType<T>,value:unknown):T{
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new ApiError(503,'SYNCPAY_INVALID_RESPONSE','Não foi possível atualizar a cobrança agora. Tente novamente em instantes.');
 return parsed.data;
}

function normalizeProviderStatus(value:unknown):ProviderStatus{
 const raw=String(value??'').toLowerCase().trim();
 if(raw==='pending'||raw==='pending_payment'||raw==='pending_first_payment')return 'pending_first_payment';
 if(raw==='active'||raw==='approved'||raw==='paid')return 'active';
 if(raw==='overdue'||raw==='past_due'||raw==='late')return 'overdue';
 if(raw==='suspended'||raw==='paused')return 'suspended';
 if(raw==='cancelled'||raw==='canceled'||raw==='expired')return 'cancelled';
 throw new ApiError(503,'SYNCPAY_INVALID_RESPONSE','Não foi possível atualizar a cobrança agora. Tente novamente em instantes.');
}

function normalizeProviderDetail(value:unknown,fallback:{token:string;planToken:string;gracePeriodDays:number}):ProviderDetail{
 const root=value&&typeof value==='object'?value as Record<string,unknown>:{};
 let raw:unknown=root.data??root;
 if(raw&&typeof raw==='object'&&'subscription' in (raw as Record<string,unknown>))raw=(raw as Record<string,unknown>).subscription;
 const detail=providerParse(looseSubscription,raw);
 const plan=typeof detail.plan==='string'?{token:detail.plan}:detail.plan;
 const token=(detail.token??detail.subscription_token??fallback.token).trim();
 const planToken=(plan?.token??detail.plan_token??fallback.planToken).trim();
 if(token.length<8||planToken.length<8)throw new ApiError(503,'SYNCPAY_INVALID_RESPONSE','Não foi possível atualizar a cobrança agora. Tente novamente em instantes.');
 if(token!==fallback.token)throw new ApiError(503,'SYNCPAY_INVALID_RESPONSE','Não foi possível confirmar a cobrança solicitada.');
 return {
  planReported:Boolean(plan?.token||detail.plan_token),token,status:normalizeProviderStatus(detail.status),started_at:iso(detail.started_at),next_charge_at:iso(detail.next_charge_at??detail.next_billing_at??detail.next_charge_date),cancelled_at:iso(detail.cancelled_at),
   plan:{token:planToken,grace_period_days:fallback.gracePeriodDays},
  charges:detail.charges??[],payment:detail.payment??null
 };
}

async function getAccessToken(fetcher:Fetcher,force=false){
 if(!force&&tokenCache&&tokenCache.expiresAt-Date.now()>60_000)return tokenCache.value;
 const clientId=process.env.SYNCPAY_CLIENT_ID,clientSecret=process.env.SYNCPAY_CLIENT_SECRET;
 if(!clientId||!clientSecret)throw new ApiError(503,'SYNCPAY_NOT_CONFIGURED','A cobrança recorrente ainda não está disponível. Tente novamente mais tarde.');
 let response:globalThis.Response;
 try{response=await fetcher(`${BASE}/auth-token`,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({client_id:clientId,client_secret:clientSecret}),signal:AbortSignal.timeout(15000)});}catch{throw new ApiError(503,'SYNCPAY_UNAVAILABLE','Não foi possível acessar a cobrança agora. Tente novamente em instantes.');}
 const payload=await parseJson(response);
 if(!response.ok)throw new SyncpayHttpError(response.status,payload);
 const parsed=providerParse(z.object({access_token:z.string().min(10),expires_in:z.number().positive().default(3600),expires_at:z.string().optional()}),payload);
 const byField=parsed.expires_at?Date.parse(parsed.expires_at):NaN;
 tokenCache={value:parsed.access_token,expiresAt:Number.isFinite(byField)?byField:Date.now()+parsed.expires_in*1000};
 return tokenCache.value;
}

async function providerRequest(fetcher:Fetcher,path:string,init:RequestInit={},retry401=true):Promise<unknown>{
 let token:string;
 try{token=await getAccessToken(fetcher);}catch(e){throw providerApiError(e);}
 let response:globalThis.Response;
 try{response=await fetcher(`${BASE}${path}`,{...init,headers:{Accept:'application/json',Authorization:`Bearer ${token}`,...(init.body?{'Content-Type':'application/json'}:{}),...(init.headers??{})},signal:init.signal??AbortSignal.timeout(15000)});}catch{throw new ApiError(503,'SYNCPAY_UNAVAILABLE','Não foi possível acessar a cobrança agora. Tente novamente em instantes.');}
 if(response.status===401&&retry401){tokenCache=null;try{await getAccessToken(fetcher,true);}catch(e){throw providerApiError(e);}return providerRequest(fetcher,path,init,false);}
 const payload=await parseJson(response);
 if(!response.ok){logSyncpayHttpError(path,init.method??'GET',response.status,payload);throw providerApiError(new SyncpayHttpError(response.status,payload));}
 return payload;
}

// Registra o motivo da recusa da SyncPay (sem tokens, CPF, e-mail ou telefone)
// para conseguir corrigir erros como "Nao foi possivel criar a cobranca".
function logSyncpayHttpError(path:string,method:string,status:number,payload:unknown){
 const p=payload&&typeof payload==='object'?payload as Record<string,unknown>:{};
 const mask=(value:unknown)=>String(typeof value==='string'?value:JSON.stringify(value)??'')
  .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g,'<email>')
  .replace(/\d{6,}/g,'<num>')
  .slice(0,600);
 console.warn(JSON.stringify({evt:'syncpay_http_error',method,path:path.replace(/\/[A-Za-z0-9._-]{16,}/g,'/:id'),status,message:mask(p.message??''),error:mask(p.error??p.error_code??''),errors:mask(p.errors??''),action:mask(p.action??'')}));
}

function providerApiError(error:unknown):ApiError{
 if(error instanceof ApiError)return error;
 if(error instanceof SyncpayHttpError){
  const p=error.payload&&typeof error.payload==='object'?error.payload as Record<string,unknown>:{};
  if(error.status===422&&p.action==='wait_for_approval')return new ApiError(503,'SYNCPAY_ACCOUNT_PENDING','A cobrança recorrente ainda não está disponível para esta conta.');
  if(error.status===401||error.status===403)return new ApiError(503,'SYNCPAY_AUTH_ERROR','A cobrança recorrente está temporariamente indisponível. Tente novamente mais tarde.');
  if(error.status===429)return new ApiError(429,'SYNCPAY_RATE_LIMIT','Muitas tentativas em pouco tempo. Aguarde um pouco e tente novamente.');
  if(error.status===404)return new ApiError(409,'SYNCPAY_RESOURCE_NOT_FOUND','Não foi possível localizar esta cobrança. Atualize a página e tente novamente.');
  const providerCode=String(p.error??p.error_code??'').toLowerCase();
  if(error.status===409&&providerCode.includes('refund'))return new ApiError(409,'SYNCPAY_REFUND_IN_PROGRESS','Já existe um reembolso em andamento para esta cobrança.');
  if(error.status===422&&providerCode.includes('refund'))return new ApiError(422,'SYNCPAY_REFUND_UNAVAILABLE','Esta cobrança não está elegível para reembolso automático. Fale com o suporte FIO.');
  if(error.status===422)return new ApiError(422,'SYNCPAY_INVALID_REQUEST','Não foi possível criar a cobrança com esses dados. Confira as informações e tente novamente.');
 }
 return new ApiError(503,'SYNCPAY_UNAVAILABLE','Não foi possível acessar a cobrança agora. Tente novamente em instantes.');
}

async function ensureProviderPlan(db:SupabaseClient,plan:PaidPlan,cycle:BillingCycle,fetcher:Fetcher,method:'qr_code'|'pix_automatico'|'credit_card'='qr_code'):Promise<PlanMapping>{
 const config=planConfig(plan,cycle);
 const providerPlanName=method==='pix_automatico'?config.name+' · Pix Automático':method==='credit_card'?config.name+' · Cartão recorrente':config.name;
 const providerGrace=method==='qr_code'?GRACE_DAYS[cycle]:PIX_AUTO_GRACE_DAYS;
 const local=await db.from('syncpay_plan_mappings').select('plan_code,billing_cycle,amount_cents,periodicity_days,billing_method,provider_plan_token,checkout_url').eq('plan_code',plan).eq('billing_cycle',cycle).eq('billing_method',method).eq('amount_cents',config.amountCents).eq('active',true).maybeSingle();
 dbError(local.error);
 if(local.data)return local.data as PlanMapping;

 const query=new URLSearchParams({page:'1',per_page:'100',status:'active',search:providerPlanName});
 const listed=providerParse(listPlansResponse,await providerRequest(fetcher,`/subscription-plans?${query.toString()}`));
 let remote=listed.data.find(item=>item.name===providerPlanName&&cents(item.amount)===config.amountCents&&item.periodicity_days===config.periodicityDays&&item.billing_method===method);
 if(!remote){
  const created=providerParse(createPlanResponse,await providerRequest(fetcher,'/subscription-plans',{method:'POST',body:JSON.stringify({
   name:providerPlanName,description:`Assinatura ${plan} do FIO no ciclo ${cycle}.`,amount:brl(config.amountCents),periodicity_days:config.periodicityDays,
   billing_method:method,billing_advance_days:BILLING_ADVANCE[cycle],grace_period_days:providerGrace,max_retry_attempts:MAX_RETRIES
  })}));
  remote=created.data;
 }
 const row={plan_code:plan,billing_cycle:cycle,amount_cents:config.amountCents,periodicity_days:config.periodicityDays,billing_method:method,provider_plan_token:remote.token,checkout_url:remote.checkout_url??null,active:true,updated_at:new Date().toISOString()};
 const saved=await db.from('syncpay_plan_mappings').upsert(row,{onConflict:'plan_code,billing_cycle,billing_method,amount_cents'}).select('plan_code,billing_cycle,amount_cents,periodicity_days,billing_method,provider_plan_token,checkout_url').single();
 dbError(saved.error);return saved.data as PlanMapping;
}

async function getProviderDetail(token:string,fetcher:Fetcher,fallback:{planToken:string;gracePeriodDays:number}){return normalizeProviderDetail(await providerRequest(fetcher,`/subscriptions/${encodeURIComponent(token)}`),{token,...fallback});}

type PaymentView={pixCode:string|null;qrCode:string|null;identifier:string|null;expiresAt:string|null;mandateStatus?:string|null};
function paymentFromDetail(detail:ProviderDetail):PaymentView|null{
 const charge=detail.charges.find(item=>['pending','created','waiting_payment'].includes(String(item.status).toLowerCase())&&item.payment?.pix_code);
 if(charge)return {pixCode:charge.payment?.pix_code??null,qrCode:charge.payment?.qr_code??null,identifier:charge.payment?.identifier??null,expiresAt:iso(charge.expires_at)};
 if(detail.payment?.pix_code)return {pixCode:detail.payment.pix_code??null,qrCode:detail.payment.qr_code??null,identifier:detail.payment.identifier??null,expiresAt:iso(detail.payment.expires_at)};
 if(detail.payment?.mandate_id&&detail.payment.qr_code)return {pixCode:null,qrCode:detail.payment.qr_code,identifier:detail.payment.mandate_id,expiresAt:null,mandateStatus:detail.payment.mandate_status??null};
 return null;
}

function paymentFromChargePayload(value:unknown){
 let raw:unknown=value;
 for(let depth=0;depth<4;depth++){
  if(!raw||typeof raw!=='object')return null;
  const record=raw as Record<string,unknown>;
  if(record.charge&&typeof record.charge==='object'){
   const parsed=chargeSchema.safeParse(record.charge);
   const charge=parsed.success?parsed.data:null;
   if(charge?.payment?.pix_code)return {pixCode:charge.payment.pix_code,qrCode:charge.payment.qr_code??null,identifier:charge.payment.identifier??null,expiresAt:iso(charge.expires_at)};
  }
  const direct=loosePayment.safeParse(record.payment??record);
  if(direct.success&&direct.data.pix_code)return {pixCode:direct.data.pix_code,qrCode:direct.data.qr_code??null,identifier:direct.data.identifier??null,expiresAt:iso(direct.data.expires_at)};
  raw=record.data??record.subscription??null;
 }
 return null;
}

function accessUntil(detail:ProviderDetail){
 const next=iso(detail.next_charge_at);
 if(detail.status==='active'||detail.status==='overdue'){
  if(!next)return null;
  return next; // FIO access ends at due date, not after payment grace.
 }
 return null;
}

function stateEventKey(prefix:string,detail:ProviderDetail){
 return createHash('sha256').update([prefix,detail.token,detail.status,detail.plan.token,detail.next_charge_at??'',detail.cancelled_at??'',JSON.stringify(detail.charges.map(c=>[c.cycle_number,c.status,c.paid_at,c.payment?.identifier]))].join('|')).digest('hex');
}

async function applyProviderTruth(db:SupabaseClient,detail:ProviderDetail,event:{key:string;name:string;occurredAt:string;bodyHash:string}){
 // A late event from an old recurring contract must never override a paid annual purchase.
 const owner=await db.from('saas_provider_subscriptions').select('barbershop_id')
  .eq('provider','syncpay').eq('provider_subscription_token',detail.token).maybeSingle();
 dbError(owner.error);
 if(owner.data&&await getActiveAnnualBilling(owner.data.barbershop_id,db))return {ignoredAnnualContract:true};
 await reconcilePlanChange(db,detail);
 const mapped=await db.from('syncpay_plan_mappings').select('billing_cycle,billing_method').eq('provider_plan_token',detail.plan.token).maybeSingle();dbError(mapped.error);
 if(mapped.data)detail.plan.grace_period_days=['pix_automatico','credit_card'].includes(mapped.data.billing_method)?PIX_AUTO_GRACE_DAYS:GRACE_DAYS[mapped.data.billing_cycle as BillingCycle];
 const until=accessUntil(detail);
 if((detail.status==='active'||detail.status==='overdue')&&!until)throw new ApiError(503,'SYNCPAY_INCOMPLETE_STATE','Não foi possível confirmar a validade da assinatura agora. Tente novamente em instantes.');
 const result=await db.rpc('apply_syncpay_subscription_state',{
  p_event_key:event.key,p_event_name:event.name,p_occurred_at:event.occurredAt,p_body_sha256:event.bodyHash,
  p_subscription_token:detail.token,p_provider_status:detail.status,p_plan_token:detail.plan.token,p_started_at:iso(detail.started_at),p_access_until:until
 });
 dbError(result.error);
 if(detail.status==='active'&&until){
  // Provider evidence: paid charge, not merely started_at or an activated mandate.
  const paid=[...detail.charges].filter(charge=>Boolean(iso(charge.paid_at))&&['paid','completed','approved'].includes(String(charge.status).toLowerCase()))
   .sort((a,b)=>Date.parse(b.paid_at??'')-Date.parse(a.paid_at??''))[0];
  if(paid?.paid_at){
   const current=await db.from('saas_provider_subscriptions').select('barbershop_id').eq('provider','syncpay').eq('provider_subscription_token',detail.token).eq('is_current',true).maybeSingle();
   dbError(current.error);
   if(current.data){
    const verified=await db.rpc('fio_mark_verified_paid_period_v1',{p_shop:current.data.barbershop_id,p_token:detail.token,p_due:until,p_paid_at:iso(paid.paid_at)});
    dbError(verified.error);
   }
  }
 }
 if(detail.status==='cancelled'){
  const current=await db.from('saas_provider_subscriptions').select('barbershop_id').eq('provider','syncpay').eq('provider_subscription_token',detail.token).eq('is_current',true).maybeSingle();
  dbError(current.error);
  if(current.data){
   const confirmed=await db.rpc('fio_finalize_paid_cancellation_v1',{p_shop:current.data.barbershop_id,p_token:detail.token});
   dbError(confirmed.error);
  }
 }
 return result.data;
}

function firstPaidCharge(detail:ProviderDetail){
 const paid=detail.charges.filter(item=>Boolean(item.paid_at)&&['paid','completed','approved'].includes(String(item.status).toLowerCase()));
 return paid.sort((a,b)=>{
  const ac=a.cycle_number??Number.MAX_SAFE_INTEGER,bc=b.cycle_number??Number.MAX_SAFE_INTEGER;
  if(ac!==bc)return ac-bc;
  return Date.parse(a.paid_at??'')-Date.parse(b.paid_at??'');
 })[0]??null;
}

function refundWindow(detail:ProviderDetail,now=Date.now()){
 const charge=firstPaidCharge(detail);
 if(!charge?.paid_at)return {eligible:false,deadline:null,identifier:null};
 if(charge.cycle_number!=null&&charge.cycle_number!==1)return {eligible:false,deadline:null,identifier:null};
 const paidAt=Date.parse(charge.paid_at);
 if(!Number.isFinite(paidAt))return {eligible:false,deadline:null,identifier:null};
 const deadlineMs=paidAt+7*86_400_000;
 return {eligible:now<=deadlineMs,deadline:new Date(deadlineMs).toISOString(),identifier:charge.payment?.identifier??null};
}

export function sameSyncpayOffer(a:{plan:string;cycle:string;billingMethod?:string},b:{plan:string;cycle:string;method:string}){
 return a.plan===b.plan&&a.cycle===b.cycle&&a.billingMethod===b.method;
}
function billingResponse(link:ProviderLink,detail:ProviderDetail,paymentOverride?:PaymentView|null,method:'qr_code'|'pix_automatico'|'credit_card'='qr_code'){
 const refund=refundWindow(detail);
 const mandate=detail.payment?.mandate_id&&detail.payment?.qr_code
  ?{pixCode:null,qrCode:detail.payment.qr_code,identifier:detail.payment.mandate_id,expiresAt:null,mandateStatus:detail.payment.mandate_status??null}
  :null;
 // Em Pix Automático, um QR comum de cobrança nunca deve substituir o mandato bancário.
 const payment=method==='pix_automatico'?(paymentOverride??mandate):(paymentOverride??paymentFromDetail(detail));
 return {provider:'syncpay' as const,billingMethod:method,providerStatus:detail.status,plan:link.plan_code,cycle:link.billing_cycle,amountCents:link.amount_cents,nextChargeAt:iso(detail.next_charge_at),payment,refund:{eligible:refund.eligible,deadline:refund.deadline}};
}

async function currentLink(db:SupabaseClient,shopId:string){
 const r=await db.from('saas_provider_subscriptions').select('id,barbershop_id,provider_subscription_token,provider_plan_token,plan_code,billing_cycle,amount_cents,provider_status,is_current,last_event_at').eq('barbershop_id',shopId).eq('provider','syncpay').eq('is_current',true).maybeSingle();
 dbError(r.error);return r.data as ProviderLink|null;
}

async function setEnrollmentIntent(db:SupabaseClient,id:string,state:'creating'|'uncertain'|'linked'|'failed',subscriptionToken:string|null,errorCode:string|null){
 const r=await db.from('syncpay_enrollment_intents').update({state,provider_subscription_token:subscriptionToken,last_error_code:errorCode,updated_at:new Date().toISOString()}).eq('id',id);
 dbError(r.error);
}

function enrollmentFailureIsKnown(error:unknown){
 if(!(error instanceof ApiError))return false;
 return ['INVALID_DOCUMENT','BILLING_EMAIL_REQUIRED','SYNCPAY_ACCOUNT_PENDING','SYNCPAY_AUTH_ERROR','SYNCPAY_RATE_LIMIT','SYNCPAY_RESOURCE_NOT_FOUND','SYNCPAY_INVALID_REQUEST'].includes(error.code);
}

function pickRecoverableSubscriber(items:z.infer<typeof subscriberResource>[],email:string,intentCreatedAt:string){
 const wanted=email.trim().toLowerCase(),created=Date.parse(intentCreatedAt);
 if(!wanted||!Number.isFinite(created))return null;
 const floor=created-10*60_000,ceiling=Date.now()+5*60_000;
 const candidates=items.filter(item=>{
  const started=Date.parse(item.started_at??'');
  return item.subscriber_email?.trim().toLowerCase()===wanted
   && !['cancelled','canceled'].includes(String(item.status??'').toLowerCase())
   && Number.isFinite(started)&&started>=floor&&started<=ceiling;
 });
 return candidates.sort((a,b)=>Date.parse(b.started_at??'')-Date.parse(a.started_at??''))[0]??null;
}

async function recoverOpenEnrollment(ctx:TenantContext,fetcher:Fetcher,forceReset=false){
 const db=adminDb();
 const open=await db.from('syncpay_enrollment_intents')
  .select('id,provider_plan_token,plan_code,billing_cycle,state,provider_subscription_token,created_at,updated_at')
  .eq('barbershop_id',ctx.shopId).in('state',['creating','uncertain']).order('created_at',{ascending:false}).limit(1).maybeSingle();
 dbError(open.error);
 if(!open.data)return {billing:null,blocked:false};
 const intent=open.data as OpenEnrollmentRow;
 const mapping=await db.from('syncpay_plan_mappings').select('provider_plan_token,billing_cycle,billing_method').eq('provider_plan_token',intent.provider_plan_token).maybeSingle();
 dbError(mapping.error);
 if(!mapping.data){
  const age=Date.now()-Date.parse(intent.updated_at);
  if(Number.isFinite(age)&&age>=30*60_000){await setEnrollmentIntent(db,intent.id,'failed',null,'SYNCPAY_PLAN_MAPPING_MISSING');return {billing:null,blocked:false};}
  return {billing:null,blocked:true};
 }
 const enrollmentMethod=mapping.data.billing_method as 'qr_code'|'pix_automatico'|'credit_card';
 const finalize=async(token:string)=>{
  const detail=await getProviderDetail(token,fetcher,{planToken:intent.provider_plan_token,gracePeriodDays:enrollmentMethod==='qr_code'?GRACE_DAYS[intent.billing_cycle]:PIX_AUTO_GRACE_DAYS});
  const known=await db.from('saas_provider_subscriptions').select('id,barbershop_id').eq('provider_subscription_token',detail.token).maybeSingle();
  dbError(known.error);
  if(known.data){
   if(known.data.barbershop_id!==ctx.shopId)throw new ApiError(409,'SYNCPAY_SUBSCRIPTION_CONFLICT','A assinatura recuperada pertence a outro estabelecimento. Fale com o suporte FIO.');
   const demote=await db.from('saas_provider_subscriptions').update({is_current:false,updated_at:new Date().toISOString()}).eq('barbershop_id',ctx.shopId).eq('provider','syncpay').eq('is_current',true).neq('id',known.data.id);
   dbError(demote.error);
   const promote=await db.from('saas_provider_subscriptions').update({is_current:true,updated_at:new Date().toISOString()}).eq('id',known.data.id);
   dbError(promote.error);
  }else{
   const bound=await db.rpc('bind_syncpay_subscription',{p_shop:ctx.shopId,p_subscription_token:detail.token,p_provider_plan_token:intent.provider_plan_token,p_actor:ctx.userId,p_terms_version:enrollmentMethod==='credit_card'?'fio-card-recurring-v1':enrollmentMethod==='pix_automatico'?'fio-pixauto-terms-v1':'fio-subscription-v1'});
   dbError(bound.error);
  }
  await setEnrollmentIntent(db,intent.id,'linked',detail.token,null);
  const link=await currentLink(db,ctx.shopId);
  if(!link)throw new ApiError(503,'BILLING_STATE_ERROR','A assinatura existe, mas o FIO não conseguiu recuperar o vínculo.');
  await applyProviderTruth(db,detail,{key:stateEventKey('enrollment-auto-recovery',detail),name:'reconcile',occurredAt:new Date().toISOString(),bodyHash:createHash('sha256').update(JSON.stringify(detail)).digest('hex')});
  return billingResponse(link,detail,undefined,enrollmentMethod);
 };
 if(intent.provider_subscription_token){
  try{return {billing:await finalize(intent.provider_subscription_token),blocked:false};}
  catch{return {billing:null,blocked:true};}
 }
 const user=await db.auth.admin.getUserById(ctx.userId),email=user.data.user?.email?.trim().toLowerCase()??'';
 if(email){
  try{
   const query=new URLSearchParams({page:'1',per_page:'50',search:email});
   const listed=providerParse(listSubscribersResponse,await providerRequest(fetcher,`/subscription-plans/${encodeURIComponent(intent.provider_plan_token)}/subscribers?${query.toString()}`));
   const candidate=pickRecoverableSubscriber(listed.data,email,intent.created_at);
   if(candidate)return {billing:await finalize(candidate.token),blocked:false};
  }catch(error){
   if(error instanceof ApiError&&['SYNCPAY_AUTH_ERROR','SYNCPAY_ACCOUNT_PENDING','SYNCPAY_RATE_LIMIT','SYNCPAY_UNAVAILABLE'].includes(error.code))return {billing:null,blocked:true};
  }
 }
 const age=Date.now()-Date.parse(intent.updated_at);
 const resetAfter=forceReset?5*60_000:30*60_000;
 if(Number.isFinite(age)&&age>=resetAfter){
  await setEnrollmentIntent(db,intent.id,'failed',null,forceReset?'SYNCPAY_ENROLLMENT_RESET_BY_OWNER':'SYNCPAY_STALE_ENROLLMENT');
  return {billing:null,blocked:false};
 }
 return {billing:null,blocked:true};
}

export async function recoverSyncpayEnrollment(ctx:TenantContext,raw:unknown,fetcher:Fetcher=fetch){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Somente o responsável pode verificar a tentativa de assinatura.');
 if(await getActiveAnnualBilling(ctx.shopId,adminDb()))throw new ApiError(409,'ANNUAL_ACTIVE_CONTRACT','Existe uma compra anual vigente. Consulte Minha assinatura antes de iniciar outra cobrança.');
 z.object({confirmed:z.literal(true)}).strict().parse(raw);
 const result=await recoverOpenEnrollment(ctx,fetcher,true);
 if(result.billing)return {configured:true,subscription:result.billing,cleared:false};
 if(result.blocked)throw new ApiError(409,'SYNCPAY_ENROLLMENT_IN_PROGRESS','A tentativa ainda é recente. Aguarde até 5 minutos da última tentativa e verifique novamente.');
 return {configured:true,subscription:null,cleared:true};
}


const cardSealResponse=z.object({data:z.object({token:z.string().regex(/^card_token\./),brand:z.string().max(40).optional(),last4:z.string().regex(/^\d{4}$/).optional()})});
export async function sealSyncpayCard(ctx:TenantContext,raw:unknown,fetcher:Fetcher=fetch){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Somente o responsável pode preparar o cartão.');
 if(!syncpayCardConfigured())throw new ApiError(503,'SYNCPAY_CARD_NOT_AVAILABLE','A modalidade de cartão está desativada.');
 const input=z.object({card:z.object({number:z.string().regex(/^\d{13,19}$/),holder_name:z.string().trim().min(5).max(80),expiry_month:z.string().regex(/^(0[1-9]|1[0-2])$/),expiry_year:z.string().regex(/^20\d{2}$/),cvv:z.string().regex(/^\d{3,4}$/)}).strict()}).strict().parse(raw);
 const now=new Date(), expMonth=Number(input.card.expiry_month), expYear=Number(input.card.expiry_year);
 if(expYear<now.getUTCFullYear()||(expYear===now.getUTCFullYear()&&expMonth<now.getUTCMonth()+1))throw new ApiError(400,'CARD_EXPIRED','Validade do cartão vencida.');
 // O objeto com PAN/CVV só existe nesta requisição e não deve ser registrado em logs nem banco.
 const response=providerParse(cardSealResponse,await providerRequest(fetcher,'/card-tokens',{method:'POST',body:JSON.stringify({card:input.card})},false));
 return {token:response.data.token,brand:response.data.brand??null,last4:response.data.last4??null};
}
export function syncpayBuyerIp(raw:string|undefined):string|null{
 // x-vercel-forwarded-for is supplied by our edge, never by the checkout body.
 // Only add a syntactically valid public IPv4/IPv6. No headers = omit, do not use server IP.
 const candidate=raw?.split(',')[0]?.trim()??'';
 if(!candidate||candidate.length>45||isIP(candidate)===0)return null;
 if(candidate.includes(':')){
  const lower=candidate.toLowerCase();
  if(lower==='::'||lower==='::1'||lower.startsWith('fe80:')||lower.startsWith('fc')||lower.startsWith('fd'))return null;
  return candidate;
 }
 const octets=candidate.split('.').map(Number);
 if(octets[0]===0||octets[0]===10||octets[0]===127||octets[0]===169&&octets[1]===254||octets[0]===192&&octets[1]===168||octets[0]===172&&octets[1]>=16&&octets[1]<=31)return null;
 return candidate;
}

function fioNewLegacyPixSalesDisabled():boolean{return true;}

export async function createSyncpaySubscription(ctx:TenantContext,raw:unknown,fetcher:Fetcher=fetch,buyerIpHeader?:string){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Esta ação é exclusiva do responsável pela barbearia.');
 if(await getActiveAnnualBilling(ctx.shopId,adminDb()))throw new ApiError(409,'ANNUAL_ACTIVE_CONTRACT','Existe uma compra anual vigente. Consulte Minha assinatura antes de iniciar outra cobrança.');
 const input=subscribeInput.parse(raw),document=digits(input.document);
 if(input.method==='qr_code'&&fioNewLegacyPixSalesDisabled())throw new ApiError(410,'SYNCPAY_LEGACY_PIX_DISABLED','Novas assinaturas por Pix manual foram encerradas. Use Pix Automático ou cartão.');
 if(input.method==='pix_automatico'&&!syncpayPixAutomaticoConfigured())throw new ApiError(503,'SYNCPAY_PIX_AUTO_NOT_AVAILABLE','O Pix Automático ainda não está disponível nesta conta.');
 if(input.method==='pix_automatico'&&input.cycle!=='monthly')throw new ApiError(422,'SYNCPAY_PIX_AUTO_MONTHLY_ONLY','Pix Automatico esta disponivel apenas no plano mensal.');
 if(input.method==='credit_card'){
  if(!syncpayCardConfigured())throw new ApiError(503,'SYNCPAY_CARD_NOT_AVAILABLE','Cartão SyncPay não habilitado.');
  if(input.cycle!=='monthly')throw new ApiError(422,'SYNCPAY_CARD_ANNUAL_SEPARATE','Plano anual parcelado é uma compra única; não pode ser aberto como assinatura mensal.');
  if(!input.cardToken||!/^card_token\.[a-zA-Z0-9._-]{8,260}$/.test(input.cardToken))throw new ApiError(400,'SYNCPAY_CARD_TOKEN_INVALID','Token do cartão inválido ou ausente.');
 } else if(input.cardToken){throw new ApiError(400,'SYNCPAY_CARD_TOKEN_FORBIDDEN','Token de cartão inesperado para este pagamento.');}
 const phone=digits(input.phone??ctx.member.phone??'');
 if(input.method==='credit_card'&&phone.length<10)
  throw new ApiError(400,'SYNCPAY_CARD_PHONE_REQUIRED','Informe um telefone válido com DDD antes de pagar com cartão.');
 const modeResult=await ctx.db.from('barbershops').select('operation_mode').eq('id',ctx.shopId).single();dbError(modeResult.error);
 if(!modeResult.data)throw new ApiError(404,'INVALID_SHOP','Barbearia não encontrada.');
 const operationMode=modeResult.data.operation_mode as 'SHOP'|'SOLO';
 if(operationMode==='SOLO'&&input.plan!=='SOLO'&&input.plan!=='SOLO_PREMIUM')throw new ApiError(400,'INVALID_PLAN','No modo solo, escolha FIO SOLO ou FIO SOLO PREMIUM.');
 if(operationMode!=='SOLO'&&(input.plan==='SOLO'||input.plan==='SOLO_PREMIUM'))throw new ApiError(400,'INVALID_PLAN','Os planos FIO SOLO são exclusivos para quem trabalha sozinho.');
 if(!validDocument(document))throw new ApiError(400,'INVALID_DOCUMENT','Informe um CPF ou CNPJ válido.');
 if(!configured())throw new ApiError(503,'SYNCPAY_NOT_CONFIGURED','A cobrança recorrente ainda não está disponível. Tente novamente mais tarde.');
 const recovered=await recoverOpenEnrollment(ctx,fetcher);
 if(recovered.billing){
  if(sameSyncpayOffer(recovered.billing,{plan:input.plan,cycle:input.cycle,method:input.method}))return recovered.billing;
  throw new ApiError(409,'SYNCPAY_SUBSCRIPTION_EXISTS','Já existe uma assinatura ou cobrança recorrente em andamento. Conclua ou cancele a atual antes de escolher outro plano.');
 }
 if(recovered.blocked)throw new ApiError(409,'SYNCPAY_ENROLLMENT_IN_PROGRESS','Uma tentativa recente ainda está sendo conferida. Aguarde alguns minutos e tente novamente.');
 const db=adminDb();
 // Nao criar outro mandato enquanto houver checkout hospedado de cartao pendente.
 // A reconciliacao do checkout antigo pode chegar por webhook mais tarde.
 if(input.method==='pix_automatico'){
  const pendingHosted=await db.from('fio_hosted_checkout_intents').select('id')
   .eq('barbershop_id',ctx.shopId).in('state',['creating','ready']).limit(1).maybeSingle();
  dbError(pendingHosted.error);
  if(pendingHosted.data)throw new ApiError(409,'SYNCPAY_HOSTED_PENDING','Existe um checkout de cartao pendente. Confira o pagamento ou fale com o suporte antes de autorizar Pix Automatico.');
 }
 const mapping=await ensureProviderPlan(db,input.plan,input.cycle,fetcher,input.method);
 const existing=await currentLink(db,ctx.shopId);
 if(existing){
  const detail=await getProviderDetail(existing.provider_subscription_token,fetcher,{planToken:existing.provider_plan_token,gracePeriodDays:GRACE_DAYS[existing.billing_cycle]});
  await applyProviderTruth(db,detail,{key:stateEventKey('pre-enroll-reconcile',detail),name:'reconcile',occurredAt:new Date().toISOString(),bodyHash:createHash('sha256').update(JSON.stringify({status:detail.status,token:detail.token,plan:detail.plan.token,next:detail.next_charge_at})).digest('hex')});
  if(['active','overdue','pending_first_payment'].includes(detail.status)){
   const previousMethod=await db.from('syncpay_plan_mappings').select('billing_method').eq('provider_plan_token',existing.provider_plan_token).maybeSingle();dbError(previousMethod.error);
   if(sameSyncpayOffer({plan:existing.plan_code,cycle:existing.billing_cycle,billingMethod:previousMethod.data?.billing_method},{plan:input.plan,cycle:input.cycle,method:input.method}))return billingResponse(existing,detail,undefined,input.method);
   throw new ApiError(409,'SYNCPAY_SUBSCRIPTION_EXISTS','Já existe uma assinatura ou cobrança recorrente em andamento. Conclua ou cancele a atual antes de escolher outro plano.');
  }
 }
 const user=await db.auth.admin.getUserById(ctx.userId);
 if(user.error||!user.data.user?.email)throw new ApiError(400,'BILLING_EMAIL_REQUIRED','Sua conta precisa de um e-mail válido para assinar o FIO.');
 const begun=await db.rpc('begin_syncpay_enrollment',{p_shop:ctx.shopId,p_provider_plan_token:mapping.provider_plan_token,p_actor:ctx.userId});dbError(begun.error);
 const intent=providerParse(enrollmentIntentSchema,begun.data) as EnrollmentIntent;
 if(!intent.same_offer)throw new ApiError(409,'SYNCPAY_ENROLLMENT_IN_PROGRESS','Já existe uma tentativa de assinatura em verificação. Para evitar cobrança duplicada, aguarde a confirmação antes de escolher outro plano.');
 if(!intent.created){
  if(!intent.provider_subscription_token)throw new ApiError(409,'SYNCPAY_ENROLLMENT_UNCERTAIN','Uma tentativa anterior ainda está sendo verificada. Para evitar uma cobrança duplicada, não gere outro Pix agora.');
  const detail=await getProviderDetail(intent.provider_subscription_token,fetcher,{planToken:mapping.provider_plan_token,gracePeriodDays:input.method==='qr_code'?GRACE_DAYS[input.cycle]:PIX_AUTO_GRACE_DAYS});
  try{
   const bound=await db.rpc('bind_syncpay_subscription',{p_shop:ctx.shopId,p_subscription_token:detail.token,p_provider_plan_token:mapping.provider_plan_token,p_actor:ctx.userId,p_terms_version:input.method==='credit_card'?'fio-card-recurring-v1':input.method==='pix_automatico'?'fio-pixauto-terms-v1':'fio-subscription-v1'});dbError(bound.error);
   await setEnrollmentIntent(db,intent.id,'linked',detail.token,null);
   const link=await currentLink(db,ctx.shopId);
   if(!link)throw new ApiError(503,'BILLING_STATE_ERROR','A assinatura existe, mas o FIO não conseguiu recuperar o vínculo. Entre em contato com o suporte.');
   await applyProviderTruth(db,detail,{key:stateEventKey('enrollment-recovery',detail),name:'reconcile',occurredAt:new Date().toISOString(),bodyHash:createHash('sha256').update(JSON.stringify(detail)).digest('hex')});
   return billingResponse(link,detail,undefined,input.method);
  }catch(e){await setEnrollmentIntent(db,intent.id,'uncertain',detail.token,e instanceof ApiError?e.code:'BILLING_STATE_ERROR');throw e;}
 }
 const payload:{name:string;email:string;document:string;phone?:string;customer_ip?:string;card?:{token:string}}={name:ctx.member.display_name,email:user.data.user.email,document};

 if(phone.length>=8)payload.phone=phone;
  if(input.method==='credit_card'){
   payload.card={token:input.cardToken!};
   const buyerIp=syncpayBuyerIp(buyerIpHeader);
   if(buyerIp)payload.customer_ip=buyerIp;
  }
 let subscriptionToken:string|null=null;
 try{
  const enrolled=providerParse(enrollResponse,await providerRequest(fetcher,`/subscription-plans/${encodeURIComponent(mapping.provider_plan_token)}/enroll`,{method:'POST',body:JSON.stringify(payload)}));
  subscriptionToken=enrolled.subscription_token;
  if(enrolled.billing_method!==input.method)throw new ApiError(503,'SYNCPAY_METHOD_MISMATCH','O provedor devolveu uma modalidade de pagamento diferente da solicitada. Nenhuma nova tentativa deve ser iniciada.');
  await setEnrollmentIntent(db,intent.id,'creating',subscriptionToken,null);
  const bound=await db.rpc('bind_syncpay_subscription',{p_shop:ctx.shopId,p_subscription_token:subscriptionToken,p_provider_plan_token:mapping.provider_plan_token,p_actor:ctx.userId,p_terms_version:input.method==='credit_card'?'fio-card-recurring-v1':input.method==='pix_automatico'?'fio-pixauto-terms-v1':'fio-subscription-v1'});dbError(bound.error);
  await setEnrollmentIntent(db,intent.id,'linked',subscriptionToken,null);
  const link=await currentLink(db,ctx.shopId);
  if(!link)throw new ApiError(503,'BILLING_STATE_ERROR','A cobrança foi criada, mas o FIO não conseguiu vincular a assinatura. Não gere outra cobrança e entre em contato com o suporte.');
  let detail:ProviderDetail;
  try{
   detail=await getProviderDetail(subscriptionToken,fetcher,{planToken:mapping.provider_plan_token,gracePeriodDays:input.method==='qr_code'?GRACE_DAYS[input.cycle]:PIX_AUTO_GRACE_DAYS});
  }catch(error){
   // Enrollment and binding already succeeded. A temporary detail read failure
   // must not mark the real subscription as uncertain or hide its initial Pix.
   if(normalizeProviderStatus(enrolled.status)!=='pending_first_payment')throw error;
   detail=normalizeProviderDetail({subscription_token:subscriptionToken,status:enrolled.status,plan_token:mapping.provider_plan_token,payment:enrolled.payment??null},{token:subscriptionToken,planToken:mapping.provider_plan_token,gracePeriodDays:input.method==='qr_code'?GRACE_DAYS[input.cycle]:PIX_AUTO_GRACE_DAYS});
   const fallback=billingResponse(link,detail,undefined,input.method);
   if(!fallback.payment?.pixCode&&enrolled.payment?.pix_code)fallback.payment={pixCode:enrolled.payment.pix_code,qrCode:enrolled.payment.qr_code??null,identifier:enrolled.payment.identifier??null,expiresAt:iso(enrolled.payment.expires_at)};
   if(input.method==='pix_automatico'&&enrolled.payment?.mandate_id&&enrolled.payment.qr_code){
    fallback.payment={pixCode:null,qrCode:enrolled.payment.qr_code,identifier:enrolled.payment.mandate_id,expiresAt:null,mandateStatus:enrolled.payment.mandate_status??null};
   }
   fallback.billingMethod=input.method;
   return input.method==='credit_card'?{...fallback,cardPaymentStatus:enrolled.payment?.status??null}:fallback;
  }
  await applyProviderTruth(db,detail,{key:stateEventKey('enrollment-confirmation',detail),name:'reconcile',occurredAt:new Date().toISOString(),bodyHash:createHash('sha256').update(JSON.stringify(detail)).digest('hex')});
  const current=await currentLink(db,ctx.shopId);
  const response=billingResponse(current??link,detail,undefined,input.method);
  // Some SyncPay responses expose the first Pix on /enroll while the detail
  // endpoint is still catching up. Keep that code if reconciliation has none.
  if(input.method==='pix_automatico'&&enrolled.payment?.mandate_id&&enrolled.payment.qr_code&&!response.payment?.qrCode){
   response.payment={pixCode:null,qrCode:enrolled.payment.qr_code,identifier:enrolled.payment.mandate_id,expiresAt:null,mandateStatus:enrolled.payment.mandate_status??null};
  }
  response.billingMethod=input.method;
  if(!response.payment?.pixCode&&enrolled.payment?.pix_code){
   response.payment={pixCode:enrolled.payment.pix_code,qrCode:enrolled.payment.qr_code??null,identifier:enrolled.payment.identifier??null,expiresAt:iso(enrolled.payment.expires_at)};
  }
  return input.method==='credit_card'?{...response,cardPaymentStatus:enrolled.payment?.status??null}:response;
 }catch(e){
  const known=!subscriptionToken&&enrollmentFailureIsKnown(e);
  await setEnrollmentIntent(db,intent.id,known?'failed':'uncertain',subscriptionToken,e instanceof ApiError?e.code:'SYNCPAY_UNKNOWN_RESULT');
  if(!known&&!subscriptionToken)throw new ApiError(503,'SYNCPAY_ENROLLMENT_UNCERTAIN','Não foi possível confirmar se a SyncPay criou a assinatura. Para evitar cobrança duplicada, não tente novamente agora.');
  throw e;
 }
}

type PlanChange={id:string;subscription_token:string;target_plan_token:string;state:string;charge_cycle:number|null;charge_amount_cents:number|null;charge_identifier:string|null;target_plan:PaidPlan;target_cycle:BillingCycle;result_type:string|null};
async function pendingPlanChange(db:SupabaseClient,token:string){
 const r=await db.from('syncpay_plan_changes').select('*').eq('subscription_token',token).in('state',['creating','uncertain','pending']).maybeSingle();dbError(r.error);return r.data as PlanChange|null;
}
export function planChangePaid(change:Pick<PlanChange,'charge_cycle'|'charge_amount_cents'|'charge_identifier'>,charges:ProviderDetail['charges']){
 if(change.charge_cycle===null||change.charge_amount_cents===null)return false;
 return charges.some(c=>c.cycle_number===change.charge_cycle&&cents(c.amount??-1)===change.charge_amount_cents&&c.status==='paid'&&Boolean(iso(c.paid_at))&&(!change.charge_identifier||c.payment?.identifier===change.charge_identifier));
}
async function reconcilePlanChange(db:SupabaseClient,detail:ProviderDetail){
 const change=await pendingPlanChange(db,detail.token);if(!change)return;
 const complete=change.state==='pending'&&detail.planReported&&detail.plan.token===change.target_plan_token&&(change.result_type==='downgrade'||change.result_type==='same_value'||planChangePaid(change,detail.charges));
 if(complete){const r=await db.from('syncpay_plan_changes').update({state:'complete',updated_at:new Date().toISOString()}).eq('id',change.id).eq('state','pending');dbError(r.error);}
}
export async function changeSyncpayPlan(ctx:TenantContext,raw:unknown,fetcher:Fetcher=fetch){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Somente o responsável pode alterar o plano.');
 if(await getActiveAnnualBilling(ctx.shopId,adminDb()))throw new ApiError(409,'ANNUAL_ACTIVE_CONTRACT','Existe uma compra anual vigente. Consulte Minha assinatura antes de iniciar outra cobrança.');
 const input=z.object({plan:z.enum(PAID_PLANS),cycle:z.enum(CYCLES),confirmed:z.literal(true)}).strict().parse(raw);
 const modeResult=await ctx.db.from('barbershops').select('operation_mode').eq('id',ctx.shopId).single();dbError(modeResult.error);
 if(!modeResult.data)throw new ApiError(404,'INVALID_SHOP','Barbearia não encontrada.');
 const operationMode=modeResult.data.operation_mode as 'SHOP'|'SOLO';
 if(operationMode==='SOLO'&&input.plan!=='SOLO'&&input.plan!=='SOLO_PREMIUM')throw new ApiError(400,'INVALID_PLAN','No modo solo, escolha FIO SOLO ou FIO SOLO PREMIUM.');
 if(operationMode!=='SOLO'&&(input.plan==='SOLO'||input.plan==='SOLO_PREMIUM'))throw new ApiError(400,'INVALID_PLAN','Os planos FIO SOLO são exclusivos para quem trabalha sozinho.');
 const db=adminDb(),link=await currentLink(db,ctx.shopId);
 if(!link)throw new ApiError(409,'SYNCPAY_NO_SUBSCRIPTION','Não há assinatura paga para alterar.');
 const existingChange=await pendingPlanChange(db,link.provider_subscription_token);
 if(existingChange)throw new ApiError(409,'SYNCPAY_CHANGE_PENDING','Há uma troca em andamento. Atualize a cobrança antes de tentar novamente.');
 const detail=await getProviderDetail(link.provider_subscription_token,fetcher,{planToken:link.provider_plan_token,gracePeriodDays:GRACE_DAYS[link.billing_cycle]});
 if(detail.status!=='active'||detail.charges.some(c=>['pending','created','waiting_payment'].includes(c.status)))throw new ApiError(409,'SYNCPAY_CHANGE_BLOCKED','Regularize a cobrança atual antes de trocar de plano.');
 // Documented change-plan endpoint is limited to legacy QR subscriptions.
 const existingMethod=await db.from('syncpay_plan_mappings').select('billing_method').eq('provider_plan_token',link.provider_plan_token).maybeSingle();
 dbError(existingMethod.error);
 if(existingMethod.data?.billing_method!=='qr_code')
  throw new ApiError(422,'SYNCPAY_CHANGE_UNSUPPORTED_METHOD','A SyncPay não permite troca imediata por esta modalidade. Cancele a renovação e contrate o novo plano após o término do período já pago.');
 const target=await ensureProviderPlan(db,input.plan,input.cycle,fetcher);
 if(target.provider_plan_token===detail.plan.token)throw new ApiError(409,'SYNCPAY_SAME_PLAN','Este já é o plano e período atuais.');
 // Provider product compatibility is checked before mutation; never assume separately created plans belong to one product.
 const resources=await Promise.all([detail.plan.token,target.provider_plan_token].map(token=>providerRequest(fetcher,`/subscription-plans/${encodeURIComponent(token)}`)));
 const compatibility=z.object({data:z.object({status:z.string(),billing_method:z.string(),product:z.object({reference_id:z.string().min(1)})})});
 const current=compatibility.safeParse(resources[0]),next=compatibility.safeParse(resources[1]);
 if(!current.success||!next.success||next.data.data.status!=='active'||current.data.data.product.reference_id!==next.data.data.product.reference_id||current.data.data.billing_method!==next.data.data.billing_method)throw new ApiError(409,'SYNCPAY_PLAN_INCOMPATIBLE','Os planos precisam ser vinculados ao mesmo produto de cobrança. Fale com o suporte.');
 const created=await db.from('syncpay_plan_changes').insert({barbershop_id:ctx.shopId,subscription_token:link.provider_subscription_token,target_plan_token:target.provider_plan_token,target_plan:input.plan,target_cycle:input.cycle,actor:ctx.userId,state:'creating'}).select('id').single();
 if(created.error?.code==='23505')throw new ApiError(409,'SYNCPAY_CHANGE_PENDING','Há uma troca em andamento.');dbError(created.error);
 const id=created.data!.id;
 try{
  const result=await providerRequest(fetcher,`/subscriptions/${encodeURIComponent(link.provider_subscription_token)}/change-plan`,{method:'PATCH',body:JSON.stringify({new_plan_token:target.provider_plan_token,reason:'Troca confirmada pelo responsável no FIO'})},false);
  const response=providerParse(z.object({plan_change:z.object({type:z.enum(['upgrade','downgrade','same_value']),to_plan_token:z.string(),proration_amount:z.union([z.string(),z.number()]).nullable().optional(),proration_charge:chargeSchema.nullable().optional()})}),result);
  if(response.plan_change.to_plan_token!==target.provider_plan_token)throw new ApiError(503,'SYNCPAY_INVALID_RESPONSE','Troca em verificação.');
  const change=response.plan_change,charge=change.proration_charge;
  if(change.type==='upgrade'&&(!charge||charge.cycle_number==null||cents(charge.amount??-1)<=0))throw new ApiError(503,'SYNCPAY_INVALID_RESPONSE','Cobrança da diferença em verificação.');
  const saved=await db.from('syncpay_plan_changes').update({state:'pending',result_type:change.type,charge_cycle:charge?.cycle_number??null,charge_amount_cents:charge?cents(charge.amount??-1):null,charge_identifier:charge?.payment?.identifier??null,updated_at:new Date().toISOString()}).eq('id',id);dbError(saved.error);
 }catch(e){
  const known=enrollmentFailureIsKnown(e);
  const saved=await db.from('syncpay_plan_changes').update({state:known?'failed':'uncertain',updated_at:new Date().toISOString()}).eq('id',id);dbError(saved.error);
  if(!known)throw new ApiError(503,'SYNCPAY_CHANGE_UNCERTAIN','Troca em verificação. Não repita a solicitação; consulte a cobrança.');throw e;
 }
 return getSyncpayBilling(ctx,fetcher);
}
export async function manageSyncpayCharge(ctx:TenantContext,raw:unknown,fetcher:Fetcher=fetch){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Somente o responsável pode gerenciar a cobrança.');
 if(await getActiveAnnualBilling(ctx.shopId,adminDb()))throw new ApiError(409,'ANNUAL_ACTIVE_CONTRACT','Existe uma compra anual vigente. Consulte Minha assinatura antes de iniciar outra cobrança.');
 const input=z.object({action:z.enum(['cancel_pending','resend','cancel_active']),confirmed:z.literal(true)}).strict().parse(raw);
 const db=adminDb(),link=await currentLink(db,ctx.shopId);
 if(!link)throw new ApiError(409,'SYNCPAY_NO_SUBSCRIPTION','Nenhuma cobrança encontrada.');
 if(await pendingPlanChange(db,link.provider_subscription_token))throw new ApiError(409,'SYNCPAY_CHANGE_PENDING','A troca está em andamento. Consulte o suporte.');
 const detail=await getProviderDetail(link.provider_subscription_token,fetcher,{planToken:link.provider_plan_token,gracePeriodDays:GRACE_DAYS[link.billing_cycle]});
 if(input.action==='cancel_pending'&&detail.status!=='pending_first_payment')throw new ApiError(409,'SYNCPAY_CHANGE_BLOCKED','A cobrança mudou. Atualize antes de continuar.');
 if(input.action==='cancel_active'&&!['active','overdue','suspended'].includes(detail.status))throw new ApiError(409,'SYNCPAY_CHANGE_BLOCKED','Esta assinatura não pode ser cancelada nesse estado. Atualize antes de continuar.');
 if(input.action==='resend'&&!['pending_first_payment','overdue'].includes(detail.status))throw new ApiError(409,'SYNCPAY_CHANGE_BLOCKED','Não há cobrança pendente para reenviar.');
 if(input.action==='cancel_active'&&detail.status==='active'){
  const prepared=await db.rpc('fio_prepare_paid_cancellation_v1',{p_shop:ctx.shopId,p_token:link.provider_subscription_token});
  dbError(prepared.error);
 }
 let payload:unknown;
 try{
  if(input.action==='resend')payload=await providerRequest(fetcher,`/subscriptions/${encodeURIComponent(link.provider_subscription_token)}/resend-charge`,{method:'PATCH'},false);
  else payload=await providerRequest(fetcher,`/subscriptions/${encodeURIComponent(link.provider_subscription_token)}/cancel`,{method:'PATCH',body:JSON.stringify({reason:input.action==='cancel_pending'?'Responsável cancelou a contratação antes do primeiro pagamento no FIO':'Responsável cancelou a renovação da assinatura pelo FIO'})},false);
 }catch(error){
  if(input.action==='resend'&&error instanceof ApiError&&error.code==='SYNCPAY_INVALID_REQUEST')throw new ApiError(422,'SYNCPAY_RESEND_REJECTED','A SyncPay não aceitou gerar outro Pix agora. Atualize o status e, se continuar assim, fale com o suporte antes de tentar novamente.');
  throw error;
 }
 if(input.action==='cancel_active'){
  // Do not promise paid retention unless the provider itself reports cancellation.
  const verified=await getProviderDetail(link.provider_subscription_token,fetcher,{planToken:link.provider_plan_token,gracePeriodDays:GRACE_DAYS[link.billing_cycle]});
  if(verified.status==='cancelled'){
   const final=await db.rpc('fio_finalize_paid_cancellation_v1',{p_shop:ctx.shopId,p_token:link.provider_subscription_token});
   dbError(final.error);
  }
 }
 if(input.action==='resend'){
  const resentPayment=paymentFromChargePayload(payload);
  if(resentPayment?.pixCode)return {configured:true,subscription:{...billingResponse(link,detail,resentPayment),change:null}};
 }
 return getSyncpayBilling(ctx,fetcher);
}

export async function requestSyncpayRefund(ctx:TenantContext,raw:unknown,fetcher:Fetcher=fetch){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Somente o responsável pode solicitar reembolso.');
 if(await getActiveAnnualBilling(ctx.shopId,adminDb()))throw new ApiError(409,'ANNUAL_ACTIVE_CONTRACT','Existe uma compra anual vigente. Consulte Minha assinatura antes de iniciar outra cobrança.');
 z.object({confirmed:z.literal(true)}).strict().parse(raw);
 if(!configured())throw new ApiError(503,'SYNCPAY_NOT_CONFIGURED','O reembolso está temporariamente indisponível.');
 const db=adminDb(),link=await currentLink(db,ctx.shopId);
 if(!link)throw new ApiError(409,'SYNCPAY_NO_SUBSCRIPTION','Nenhuma assinatura paga foi encontrada.');
 const detail=await getProviderDetail(link.provider_subscription_token,fetcher,{planToken:link.provider_plan_token,gracePeriodDays:GRACE_DAYS[link.billing_cycle]});
 const window=refundWindow(detail);
 if(!window.eligible||!window.deadline)throw new ApiError(409,'SYNCPAY_REFUND_WINDOW_EXPIRED','O prazo de 7 dias para esta primeira contratação já terminou. Você ainda pode cancelar cobranças futuras.');
 if(!window.identifier)throw new ApiError(409,'SYNCPAY_REFUND_MANUAL_REQUIRED','Não foi possível identificar automaticamente a transação paga. Fale com o suporte FIO para solicitar o reembolso.');
 const existing=await db.from('syncpay_refund_requests').select('refund_code,status,requested_at').eq('barbershop_id',ctx.shopId).eq('subscription_token',link.provider_subscription_token).maybeSingle();
 dbError(existing.error);
 if(existing.data){
  // Retentativa de reembolso nunca cria segunda devolução; mas pode reparar cancelamento pendente.
  let cancellation:'already_requested'|'needs_attention'='already_requested';
  try{
   if(detail.status!=='cancelled')await providerRequest(fetcher,`/subscriptions/${encodeURIComponent(link.provider_subscription_token)}/cancel`,{method:'PATCH',body:JSON.stringify({reason:'Cancelar renovações após pedido de reembolso registrado no FIO'})},false);
  }catch{cancellation='needs_attention';}
  return {refund:{code:existing.data.refund_code,status:existing.data.status,requestedAt:existing.data.requested_at},subscription:(await getSyncpayBilling(ctx,fetcher)).subscription,cancellation};
 }
 const transaction=providerParse(transactionResponse,await providerRequest(fetcher,`/transaction/${encodeURIComponent(window.identifier)}`));
 if(String(transaction.data.status).toLowerCase()!=='completed')throw new ApiError(409,'SYNCPAY_REFUND_NOT_READY','O pagamento ainda não está disponível para reembolso. Atualize o status e tente novamente.');
 let refunded:z.infer<typeof refundResponse>;
 try{
  refunded=providerParse(refundResponse,await providerRequest(fetcher,`/transaction/${encodeURIComponent(transaction.data.reference_id)}/refund`,{method:'POST',body:JSON.stringify({
   reason:'buyer_withdrawal',
   reason_details:'Cliente solicitou cancelamento e reembolso da primeira contratação do FIO dentro do prazo de 7 dias.'
  })},false));
 }catch(error){
  if(error instanceof ApiError&&error.code==='SYNCPAY_INVALID_REQUEST')throw new ApiError(422,'SYNCPAY_REFUND_UNAVAILABLE','A SyncPay não aceitou automatizar o reembolso desta cobrança. Fale com o suporte FIO.');
  throw error;
 }
 const saved=await db.from('syncpay_refund_requests').insert({
  barbershop_id:ctx.shopId,subscription_token:link.provider_subscription_token,transaction_reference_id:transaction.data.reference_id,
  refund_code:refunded.data.code,status:refunded.data.status,requested_at:iso(refunded.data.requested_at)??new Date().toISOString(),created_by:ctx.userId
 }).select('refund_code,status,requested_at').single();
 dbError(saved.error);
 const savedRefund=saved.data!;
 const revoked=await db.rpc('fio_revoke_paid_cancellation_v1',{p_shop:ctx.shopId,p_token:link.provider_subscription_token});
 dbError(revoked.error);
 let cancellation:'cancelled'|'needs_attention'='cancelled';
 try{
  await providerRequest(fetcher,`/subscriptions/${encodeURIComponent(link.provider_subscription_token)}/cancel`,{method:'PATCH',body:JSON.stringify({reason:'Cliente solicitou reembolso da primeira contratação dentro do prazo de 7 dias'})},false);
 }catch{cancellation='needs_attention';}
 let subscription=null;
 try{subscription=(await getSyncpayBilling(ctx,fetcher)).subscription;}catch{}
 return {refund:{code:savedRefund.refund_code,status:savedRefund.status,requestedAt:savedRefund.requested_at},subscription,cancellation};
}

export async function getSyncpayRefundTracking(ctx:TenantContext,fetcher:Fetcher=fetch){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Somente o responsável pode consultar o reembolso.');
 const db=adminDb();
 const link=await currentLink(db,ctx.shopId);
 if(!link)return {requested:false,status:null,code:null,requestedAt:null,subscriptionCancelled:null};
 const existing=await db.from('syncpay_refund_requests').select('refund_code,status,requested_at').eq('barbershop_id',ctx.shopId).eq('subscription_token',link.provider_subscription_token).maybeSingle();
 dbError(existing.error);
 if(!existing.data)return {requested:false,status:null,code:null,requestedAt:null,subscriptionCancelled:null};
 // Consulta exclusivamente pelo código gerado e armazenado pelo FIO. Nunca aceita token ou código do cliente.
 const result=await providerRequest(fetcher,'/refunds/'+encodeURIComponent(existing.data.refund_code));
 const parsed=providerParse(z.object({data:z.object({code:z.string().min(1),status:z.string().min(1)}).passthrough()}).passthrough(),result);
 if(parsed.data.code!==existing.data.refund_code)throw new ApiError(503,'SYNCPAY_INVALID_RESPONSE','Não foi possível confirmar este reembolso.');
 const detail=await getProviderDetail(link.provider_subscription_token,fetcher,{planToken:link.provider_plan_token,gracePeriodDays:GRACE_DAYS[link.billing_cycle]});
 return {requested:true,status:parsed.data.status,code:existing.data.refund_code,requestedAt:existing.data.requested_at,subscriptionCancelled:detail.status==='cancelled'};
}

export async function getSyncpayBilling(ctx:TenantContext,fetcher:Fetcher=fetch){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Esta ação é exclusiva do responsável pela barbearia.');
 if(!configured())return {configured:false,subscription:null};
 const db=adminDb(),link=await currentLink(db,ctx.shopId);
 if(!link)return {configured:true,subscription:null};
 const detail=await getProviderDetail(link.provider_subscription_token,fetcher,{planToken:link.provider_plan_token,gracePeriodDays:GRACE_DAYS[link.billing_cycle]});
 await applyProviderTruth(db,detail,{key:stateEventKey('owner-reconcile',detail),name:'reconcile',occurredAt:new Date().toISOString(),bodyHash:createHash('sha256').update(JSON.stringify({status:detail.status,token:detail.token,plan:detail.plan.token,next:detail.next_charge_at})).digest('hex')});
 if(detail.status==='cancelled'){
  const finalized=await db.rpc('fio_finalize_paid_cancellation_v1',{p_shop:ctx.shopId,p_token:detail.token});
  dbError(finalized.error);
 }
 const reconciled=await currentLink(db,ctx.shopId);
 const effectiveLink=reconciled??link;
 const planMethod=await db.from('syncpay_plan_mappings').select('billing_method').eq('provider_plan_token',effectiveLink.provider_plan_token).maybeSingle();dbError(planMethod.error);
 const effectiveMethod=planMethod.data?.billing_method==='credit_card'?'credit_card':planMethod.data?.billing_method==='pix_automatico'?'pix_automatico':'qr_code';
 const change=await pendingPlanChange(db,link.provider_subscription_token);
 if(change){detail.payment=null;detail.charges=detail.charges.filter(c=>change.charge_cycle!==null&&c.cycle_number===change.charge_cycle&&cents(c.amount??-1)===change.charge_amount_cents&&(!change.charge_identifier||c.payment?.identifier===change.charge_identifier));}
 return {configured:true,subscription:{...billingResponse(effectiveLink,detail,undefined,effectiveMethod),change:change?{plan:change.target_plan,cycle:change.target_cycle,state:change.state,type:change.result_type,amountCents:change.charge_amount_cents}:null}};
}

function isSyncpayDashboardTest(rawBody:Buffer){
 const expected='This is a test webhook payload.';
 if(rawBody.length===0||rawBody.length>2048)return false;
 const body=rawBody.toString('utf8').replace(/\u0000/g,'').trim();
 // Never swallow a real event merely because a field includes the test phrase.
 if(/"(?:event|subscription_token)"\s*:/.test(body))return false;
 if(body===expected)return true;
 const containsExpected=(value:unknown,depth=0):boolean=>{
  if(typeof value==='string')return value.trim()===expected;
  if(!value||typeof value!=='object'||depth>3)return false;
  if(Array.isArray(value))return value.some(item=>containsExpected(item,depth+1));
  return Object.values(value as Record<string,unknown>).some(item=>containsExpected(item,depth+1));
 };
 try{
  const parsed:unknown=JSON.parse(body);
  if(parsed&&typeof parsed==='object'&&('event' in parsed||'subscription_token' in parsed))return false;
  return containsExpected(parsed);
 }catch{}
 try{
  const params=new URLSearchParams(body);
  if(params.has('event')||params.has('subscription_token'))return false;
  if([...params.values()].some(value=>value.trim()===expected))return true;
 }catch{}
 // Dashboard form-data reachability checks contain a dedicated message field.
 if(body.startsWith('--')&&!/name="(?:event|subscription_token)"/.test(body))return body.split(/\r?\n/).some(line=>line===expected);
 return false;
}

export function verifySyncpayWebhook(rawBody:Buffer,headers:Request['headers'],nowSeconds=Math.floor(Date.now()/1000)){
 const secrets=webhookSecrets();
 if(!secrets.length)return false;
 const signature=String(headers['x-syncpay-signature']??'');
 if(signature){
  const parts=signature.split(',').map(x=>x.trim().split('=',2));
  const t=Number(parts.find(([k])=>k==='t')?.[1]??0),v1=parts.find(([k])=>k==='v1')?.[1]??'';
  if(Number.isFinite(t)&&t>0&&v1&&Math.abs(nowSeconds-t)<=300){
   const signed=`${t}.${rawBody.toString('utf8')}`;
   if(secrets.some(secret=>safeEqual(createHmac('sha256',secret).update(signed).digest('hex'),v1)))return true;
  }
 }
 const auth=String(headers.authorization??'').match(/^Bearer\s+(.+)$/i)?.[1]??'';
 return Boolean(auth&&secrets.some(secret=>safeEqual(secret,auth)));
}

// Fluxo de cartão sem PAN/CVV no FIO. NUNCA confundir checkout_url de plano
// com prova de pagamento: o vínculo só ocorre após verificação na SyncPay.
export const syncpayHostedCardConfigured=()=>process.env.FIO_ENABLE_SYNCPAY_HOSTED_CARD==='true'&&configured();
const hostedCardInput=z.object({plan:z.enum(PAID_PLANS),cycle:z.literal('monthly'),acceptedTerms:z.literal(true)}).strict();
const hostedSubscriberList=z.object({data:z.array(z.object({
 token:z.string().min(8),subscriber_email:z.string().optional().nullable(),started_at:z.string().optional().nullable(),status:z.string().optional()
}).passthrough())}).passthrough();
const HOSTED_PENDING=['creating','ready'] as const;
type HostedIntent={id:string;barbershop_id:string;actor_user_id:string;customer_email:string;plan_code:PaidPlan;billing_cycle:'monthly';provider_plan_token:string|null;checkout_url:string|null;state:string;created_at:string;provider_subscription_token:string|null};
const hostedEmail=(value:string)=>value.trim().toLowerCase();
export function safeHostedUrl(value:string|null|undefined,token:string){
 if(!value)return null;
 try{
  const url=new URL(value);
  if(url.protocol!=='https:'||url.hostname!=='app.syncpayments.com.br'||url.username||url.password)return null;
  if(url.pathname!==`/subscription/${encodeURIComponent(token)}`)return null;
  if(url.search||url.hash)return null;
  return url.toString();
 }catch{return null;}
}
async function findHostedIntent(db:SupabaseClient,shopId:string,actorId:string){
 const row=await db.from('fio_hosted_checkout_intents').select('*')
  .eq('barbershop_id',shopId).eq('actor_user_id',actorId)
  .in('state',['creating','ready']).order('created_at',{ascending:false}).limit(1).maybeSingle();
 dbError(row.error);return row.data as HostedIntent|null;
}
async function reconcileHostedToken(db:SupabaseClient,intent:HostedIntent,fetcher:Fetcher,onlyToken?:string):Promise<'pending'|'linked'|'review'> {
 if(intent.state!=='ready'||!intent.provider_plan_token)return 'pending';
 const planToken=intent.provider_plan_token;
 const query=new URLSearchParams({page:'1',per_page:'100',search:intent.customer_email});
 const listed=providerParse(hostedSubscriberList,await providerRequest(fetcher,`/subscription-plans/${encodeURIComponent(planToken)}/subscribers?${query}`));
 const earliest=Date.parse(intent.created_at)-10*60_000;
 const latest=Date.parse(intent.created_at)+7*24*60*60_000;
 const matches=listed.data.filter(item=>{
  const started=Date.parse(item.started_at??'');
  return hostedEmail(item.subscriber_email??'')===hostedEmail(intent.customer_email)&&
   Number.isFinite(started)&&started>=earliest&&started<=latest&&(!onlyToken||item.token===onlyToken);
 });
 if(matches.length!==1)return matches.length>1?'review':'pending';
 const candidate=matches[0];
 const detail=await getProviderDetail(candidate.token,fetcher,{planToken,gracePeriodDays:PIX_AUTO_GRACE_DAYS});
 if(detail.plan.token!==planToken||!detail.planReported)return 'review';
 // Mesmo um cartão autorizado NÃO é pagamento confirmado.
 if(detail.status!=='active')return 'pending';
 const existing=await db.from('saas_provider_subscriptions').select('barbershop_id')
  .eq('provider','syncpay').eq('provider_subscription_token',candidate.token).maybeSingle();
 dbError(existing.error);
 if(existing.data&&existing.data.barbershop_id!==intent.barbershop_id)return 'review';
 const current=await currentLink(db,intent.barbershop_id);
 if(current&&current.provider_subscription_token!==candidate.token&&['active','pending_first_payment','overdue','suspended'].includes(current.provider_status))return 'review';
 if(!existing.data){
  const bound=await db.rpc('bind_syncpay_subscription',{
   p_shop:intent.barbershop_id,p_subscription_token:candidate.token,p_provider_plan_token:planToken,
   p_actor:intent.actor_user_id,p_terms_version:'fio-hosted-card-v1'
  });dbError(bound.error);
 }
 await applyProviderTruth(db,detail,{key:stateEventKey('hosted-card-confirmed',detail),name:'reconcile',occurredAt:new Date().toISOString(),bodyHash:createHash('sha256').update(`${intent.id}:${candidate.token}`).digest('hex')});
 const saved=await db.from('fio_hosted_checkout_intents').update({state:'linked',provider_subscription_token:candidate.token,updated_at:new Date().toISOString()}).eq('id',intent.id).eq('state','ready');dbError(saved.error);
 return 'linked';
}
export async function startSyncpayHostedCard(ctx:TenantContext,raw:unknown,fetcher:Fetcher=fetch){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Somente o dono pode contratar.');
 if(await getActiveAnnualBilling(ctx.shopId,adminDb()))throw new ApiError(409,'ANNUAL_ACTIVE_CONTRACT','Existe uma compra anual vigente. Consulte Minha assinatura antes de iniciar outra cobrança.');
 if(!syncpayHostedCardConfigured())throw new ApiError(503,'SYNCPAY_HOSTED_CARD_DISABLED','Cartão hospedado ainda não foi ativado.');
 const input=hostedCardInput.parse(raw);
 const mode=await ctx.db.from('barbershops').select('operation_mode').eq('id',ctx.shopId).single();dbError(mode.error);
 if(mode.data?.operation_mode==='SOLO'&&!['SOLO','SOLO_PREMIUM'].includes(input.plan))throw new ApiError(400,'INVALID_PLAN','Escolha um plano SOLO.');
 if(mode.data?.operation_mode!=='SOLO'&&!['PRO','PREMIUM'].includes(input.plan))throw new ApiError(400,'INVALID_PLAN','Escolha um plano de equipe.');
 const db=adminDb();
 const link=await currentLink(db,ctx.shopId);
 if(link&&['active','pending_first_payment','overdue','suspended'].includes(link.provider_status))throw new ApiError(409,'SYNCPAY_SUBSCRIPTION_EXISTS','Já existe assinatura ativa ou pendente para esta barbearia.');
 const user=await db.auth.admin.getUserById(ctx.userId);
 if(user.error||!user.data.user?.email||!user.data.user.email_confirmed_at)throw new ApiError(400,'BILLING_EMAIL_REQUIRED','Confirme seu e-mail antes de pagar.');
 const email=hostedEmail(user.data.user.email);
 // O checkout de plano é compartilhável. Um único intento ativo por e-mail impede
 // conciliação ambígua entre barbearias gerenciadas pela mesma conta.
 const ownPending=await findHostedIntent(db,ctx.shopId,ctx.userId);
 if(ownPending){
  const same=ownPending.plan_code===input.plan&&ownPending.billing_cycle===input.cycle;
  if(same&&ownPending.state==='ready'&&ownPending.provider_plan_token){
   const verified=safeHostedUrl(ownPending.checkout_url,ownPending.provider_plan_token);
   if(verified)return {url:verified,pending:true};
  }
  throw new ApiError(409,'SYNCPAY_HOSTED_PENDING','Há um checkout em preparação ou aguardando pagamento. Verifique ou procure o suporte antes de tentar outro.');
 }
 const conflict=await db.from('fio_hosted_checkout_intents').select('id').eq('customer_email',email).in('state',['creating','ready']).limit(1).maybeSingle();dbError(conflict.error);
 if(conflict.data)throw new ApiError(409,'SYNCPAY_HOSTED_PENDING','Há outra contratação pendente para este e-mail. Finalize antes de iniciar outra.');
 const config=planConfig(input.plan,'monthly');
 const started=await db.from('fio_hosted_checkout_intents').insert({barbershop_id:ctx.shopId,actor_user_id:ctx.userId,customer_email:email,plan_code:input.plan,billing_cycle:'monthly',amount_cents:config.amountCents,state:'creating',terms_version:'fio-hosted-card-v1'}).select('id').single();
 if(started.error?.code==='23505')throw new ApiError(409,'SYNCPAY_HOSTED_PENDING','Já existe checkout pendente.');
 dbError(started.error);
 try{
  const mapping=await ensureProviderPlan(db,input.plan,'monthly',fetcher,'credit_card');
  const url=safeHostedUrl(mapping.checkout_url,mapping.provider_plan_token);
  if(!url)throw new ApiError(503,'SYNCPAY_HOSTED_URL_INVALID','A SyncPay não retornou checkout hospedado de cartão validado. Nenhuma cobrança foi iniciada.');
  const saved=await db.from('fio_hosted_checkout_intents').update({state:'ready',provider_plan_token:mapping.provider_plan_token,checkout_url:url,updated_at:new Date().toISOString()}).eq('id',started.data!.id).eq('state','creating');dbError(saved.error);
  return {url,pending:true};
 }catch(error){
  await db.from('fio_hosted_checkout_intents').update({state:'failed',updated_at:new Date().toISOString()}).eq('id',started.data!.id).eq('state','creating');
  throw error;
 }
}
export async function getSyncpayHostedCardStatus(ctx:TenantContext,fetcher:Fetcher=fetch){
 if(ctx.member.role!=='OWNER')throw new ApiError(403,'FORBIDDEN','Somente o dono pode consultar.');
 const db=adminDb();
 const row=await db.from('fio_hosted_checkout_intents').select('*').eq('barbershop_id',ctx.shopId).eq('actor_user_id',ctx.userId).order('created_at',{ascending:false}).limit(1).maybeSingle();dbError(row.error);
 const intent=row.data as HostedIntent|null;
 if(!intent)return {state:'none',pending:false};
 if(intent.state==='linked')return {state:'linked',pending:false};
 if(intent.state!=='ready')return {state:intent.state,pending:intent.state==='creating'};
 try{
  const status=await reconcileHostedToken(db,intent,fetcher);
  return {state:status==='linked'?'linked':status==='review'?'review':'pending',pending:status==='pending'};
 }catch{return {state:'pending',pending:true,verificationUnavailable:true};}
}
export async function bindHostedFromWebhook(event:{subscription_token:string;plan_token?:string},fetcher:Fetcher=fetch,db:SupabaseClient=adminDb()){
 if(!event.plan_token)return false;
 const intents=await db.from('fio_hosted_checkout_intents').select('*')
  .eq('provider_plan_token',event.plan_token).eq('state','ready').limit(10);
 dbError(intents.error);
 for(const entry of intents.data??[]){
  const state=await reconcileHostedToken(db,entry as HostedIntent,fetcher,event.subscription_token);
  if(state==='linked')return true;
 }
 return false;
}

export async function handleSyncpayWebhook(req:Request,res:ExpressResponse,fetcher:Fetcher=fetch){
 const raw=Buffer.isBuffer(req.body)?req.body:Buffer.from('');
 if(!raw.length)throw new ApiError(400,'INVALID_WEBHOOK','Webhook vazio.');
 // The SyncPay dashboard's manual "send test" action uses a fixed synthetic payload.
 // It is only a reachability check, so acknowledge that exact payload without mutating state.
 // Real events still fail closed unless their HMAC/Bearer authentication is valid.
 if(isSyncpayDashboardTest(raw)){res.status(200).json({received:true,test:true});return;}
 if(!verifySyncpayWebhook(raw,req.headers))throw new ApiError(401,'INVALID_WEBHOOK_SIGNATURE','Assinatura do webhook inválida.');
 let parsed:unknown;try{parsed=JSON.parse(raw.toString('utf8'));}catch{throw new ApiError(400,'INVALID_WEBHOOK','Webhook inválido.');}
 const base=z.object({event:z.string().min(1).max(80)}).passthrough().parse(parsed);
 if(!SUBSCRIPTION_EVENTS.has(base.event)){res.status(200).json({received:true,ignored:true});return;}
 const event=webhookEnvelope.parse(parsed);
 const db=adminDb();
 const known=await db.from('saas_provider_subscriptions').select('id,provider_plan_token,billing_cycle').eq('provider','syncpay').eq('provider_subscription_token',event.subscription_token).maybeSingle();
 dbError(known.error);
 if(!known.data){
  const linked=await bindHostedFromWebhook(event,fetcher,db);
  if(linked){res.status(200).json({received:true,hosted:true});return;}
  res.status(200).json({received:true,ignored:true});return;
 }
 const knownLink=known.data as {id:string;provider_plan_token:string;billing_cycle:BillingCycle};
 const detail=await getProviderDetail(event.subscription_token,fetcher,{planToken:event.plan_token??knownLink.provider_plan_token,gracePeriodDays:GRACE_DAYS[knownLink.billing_cycle]});
 const bodyHash=createHash('sha256').update(raw).digest('hex');
 const key=createHash('sha256').update([event.event,event.subscription_token,event.occurred_at,event.plan_token??'',event.status??'',event.next_charge_at??''].join('|')).digest('hex');
 await applyProviderTruth(db,detail,{key,name:event.event,occurredAt:new Date(event.occurred_at).toISOString(),bodyHash});
 res.status(200).json({received:true});
}


/**
 * Diagnostico de permissao somente no servidor. Um plano temporario nao possui
 * assinante nem pagamento. Nao exponha tokens nem detalhes de resposta do provedor.
 */
export async function diagnosePixAutomaticoPermission(fetcher:Fetcher=fetch){
 return diagnoseSyncpayPlanMethodPermission('pix_automatico',fetcher);
}

export async function diagnoseCreditCardPermission(fetcher:Fetcher=fetch){
 return diagnoseSyncpayPlanMethodPermission('credit_card',fetcher);
}

async function diagnoseSyncpayPlanMethodPermission(method:'pix_automatico'|'credit_card',fetcher:Fetcher){
 if(!configured())return {status:'not_configured'};
 let accessToken:string;
 try{accessToken=await getAccessToken(fetcher,true);}
 catch{return {status:'auth_unavailable'};}
 const name=(method==='credit_card'?'FIO-CARD-TECH-CHECK-':'FIO-PIX-AUTO-TECH-CHECK-')+randomBytes(8).toString('hex');
 let planToken:string|null=null;
 let createHttp:number|null=null;
 const headers={Accept:'application/json',Authorization:'Bearer '+accessToken};
 try{
  const response=await fetcher(BASE+'/subscription-plans',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
   headers:{...headers,'Content-Type':'application/json'},
   body:JSON.stringify({name,description:'Diagnostico sem assinantes nem cobranças',amount:'50.00',periodicity_days:30,billing_method:method,billing_advance_days:3,grace_period_days:2,max_retry_attempts:1})
  });
  createHttp=response.status;
  const payload=await parseJson(response);
  if(response.status!==201)return {status:[403,422].includes(response.status)?'permission_not_confirmed':'provider_error',createHttp};
  const parsed=z.object({data:z.object({token:z.string().min(8).max(200)}).passthrough()}).safeParse(payload);
  if(!parsed.success)return {status:'create_response_invalid',createHttp};
  planToken=parsed.data.data.token;
 }catch{return {status:'network_error',createHttp};}
 // E imprescindivel arquivar antes de declarar que a permissao esta pronta.
 try{
  const deletion=await fetcher(BASE+'/subscription-plans/'+encodeURIComponent(planToken),{method:'DELETE',redirect:'error',headers,signal:AbortSignal.timeout(15000)});
  return {status:deletion.status===204?'capability_confirmed':'archive_not_confirmed',createHttp,archiveHttp:deletion.status};
 }catch{return {status:'archive_not_confirmed',createHttp,archiveHttp:null};}
}

export const syncpayInternals={planConfig,validDocument,accessUntil,stateEventKey,isSyncpayDashboardTest,normalizeProviderDetail,paymentFromChargePayload,refundWindow,pickRecoverableSubscriber};
