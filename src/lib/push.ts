import {api} from './api';

export type DeviceKind='android-app'|'android-browser'|'iphone-app'|'iphone-browser'|'desktop';

// v2: a versao anterior marcava errado quem abria um link vindo de outro app
// (ex.: WhatsApp/Gmail no Android) e escondia a tela de planos.
const ANDROID_APP_KEY='fio-android-app-v2';
const ANDROID_PACKAGE='com.usefio.app';

// O app da Play Store abre o site com ?app=android (ou com referrer android-app://).
// Guardamos isso para o resto da sessao e proximas aberturas.
export function isAndroidApp(){
 try{
  const params=new URLSearchParams(location.search);
  if(params.get('app')==='android'||document.referrer===`android-app://${ANDROID_PACKAGE}`||document.referrer.startsWith(`android-app://${ANDROID_PACKAGE}/`))localStorage.setItem(ANDROID_APP_KEY,'1');
  localStorage.removeItem('fio-android-app');
  return localStorage.getItem(ANDROID_APP_KEY)==='1';
 }catch{return false;}
}

export function deviceKind():DeviceKind{
 const ua=navigator.userAgent;
 const ios=/iPad|iPhone|iPod/.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
 const standalone=matchMedia('(display-mode: standalone)').matches||(navigator as Navigator&{standalone?:boolean}).standalone===true;
 if(ios)return standalone?'iphone-app':'iphone-browser';
 if(/Android/i.test(ua))return isAndroidApp()||standalone?'android-app':'android-browser';
 return 'desktop';
}

export const pushSupported=()=>typeof window!=='undefined'&&'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;

export function permissionState():NotificationPermission|'unsupported'{
 return pushSupported()?Notification.permission:'unsupported';
}

type PushConfig={configured:boolean;publicKey:string};
let configCache:Promise<PushConfig>|null=null;
export function pushConfig(shopId:string){
 configCache??=api<PushConfig>('/push/config',shopId).catch(e=>{configCache=null;throw e;});
 return configCache;
}

// Registra este aparelho para receber avisos (permissao ja concedida ou pede agora).
export async function subscribeDevice(shopId:string,ask:boolean){
 const config=await pushConfig(shopId);
 if(!config.configured)return false;
 const permission=ask?await Notification.requestPermission():Notification.permission;
 if(permission!=='granted')return false;
 const registration=await navigator.serviceWorker.ready;
 const key=Uint8Array.from(atob(config.publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
 const subscription=await registration.pushManager.getSubscription()??await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
 const json=subscription.toJSON();
 await api('/push/devices',shopId,{optIn:true,endpoint:subscription.endpoint,keys:json.keys,changes:true,reminders:true});
 return true;
}
