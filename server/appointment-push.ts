import webpush from 'web-push';
import type {SupabaseClient} from '@supabase/supabase-js';
import {validPushEndpoint,publicPushConfig} from './platform-push.js';
import {dbError} from './errors.js';

type PushLocale='pt-BR'|'en'|'es'|'fr'|'de'|'it';
type Delivery={queueId:string;deviceId:string;endpoint:string;keys:{p256dh:string;auth:string};tag:string;url:string;kind:string;locale?:PushLocale};

const COPY:Record<PushLocale,{title:string;reminder:string;change:string;returnTitle:string;returnBody:string}>={
 'pt-BR':{title:'Sua agenda',reminder:'Você tem um horário nas próximas 24 horas. Abra a agenda.',change:'Há uma atualização na sua agenda. Abra para conferir.',returnTitle:'Tá na hora do corte',returnBody:'Já passou o tempo do seu último corte. Toque para agendar de novo.'},
 en:{title:'Your schedule',reminder:'You have an appointment in the next 24 hours. Open your schedule.',change:'There is an update to your schedule. Open it to check.',returnTitle:'Time for a cut',returnBody:'It has been a while since your last cut. Tap to book again.'},
 es:{title:'Tu agenda',reminder:'Tienes una cita en las próximas 24 horas. Abre tu agenda.',change:'Hay una actualización en tu agenda. Ábrela para revisarla.',returnTitle:'Es hora del corte',returnBody:'Ya pasó el tiempo de tu último corte. Toca para reservar de nuevo.'},
 fr:{title:'Votre planning',reminder:'Vous avez un rendez-vous dans les prochaines 24 heures. Ouvrez votre planning.',change:'Votre planning a été mis à jour. Ouvrez-le pour vérifier.',returnTitle:'C’est l’heure de la coupe',returnBody:'Votre dernière coupe date un peu. Touchez pour réserver à nouveau.'},
 de:{title:'Dein Terminplan',reminder:'Du hast in den nächsten 24 Stunden einen Termin. Öffne deinen Terminplan.',change:'Dein Terminplan wurde aktualisiert. Öffne ihn zur Kontrolle.',returnTitle:'Zeit für einen Schnitt',returnBody:'Dein letzter Schnitt ist eine Weile her. Tippe, um erneut zu buchen.'},
 it:{title:'La tua agenda',reminder:'Hai un appuntamento nelle prossime 24 ore. Apri la tua agenda.',change:'La tua agenda è stata aggiornata. Aprila per controllare.',returnTitle:'È ora del taglio',returnBody:'È passato un po’ dal tuo ultimo taglio. Tocca per prenotare di nuovo.'}
};

const localeCopy=(locale?:string)=>COPY[(locale&&locale in COPY?locale:'pt-BR') as PushLocale];

export async function dispatchAppointmentPush(db:SupabaseClient,send:typeof webpush.sendNotification=webpush.sendNotification){
 if(!publicPushConfig().configured)return {configured:false,sent:0,failed:0};
 // "Ta na hora do corte": entra na fila antes de enviar (falha aqui nao impede os outros avisos).
 await db.rpc('enqueue_return_reminders').then(()=>undefined,()=>undefined);
 const claim=await db.rpc('claim_appointment_push');dbError(claim.error);
 let sent=0,failed=0;
 for(const d of (claim.data??[]) as Delivery[]){
  let status='sent';
  try{
   if(!validPushEndpoint(d.endpoint)){status='expired';throw Error('INVALID_ENDPOINT');}
   const copy=localeCopy(d.locale);
   const isReturn=d.kind==='return';
   const body=isReturn?copy.returnBody:d.kind==='reminder'?copy.reminder:copy.change;
   const url=isReturn?d.url.replace('?appointment=','?repetir='):d.url;
   await send({endpoint:d.endpoint,keys:d.keys},JSON.stringify({title:isReturn?copy.returnTitle:copy.title,body,tag:isReturn?d.tag+'-return':d.tag,url}),{vapidDetails:{publicKey:process.env.VAPID_PUBLIC_KEY!,privateKey:process.env.VAPID_PRIVATE_KEY!,subject:process.env.VAPID_SUBJECT!},TTL:300,timeout:5000,urgency:'normal'});sent++;
  }catch(e){failed++;status=status==='expired'||[404,410].includes((e as {statusCode?:number}).statusCode??0)?'expired':'failed';}
  const result=await db.rpc('finish_appointment_push',{p_queue:d.queueId,p_device:d.deviceId,p_status:status});dbError(result.error);
 }
 return {configured:true,sent,failed};
}
