import {useCallback,useEffect,useState} from 'react';
import {BellRing,BellOff,X} from 'lucide-react';
import {useI18n} from '../i18n';
import type {WorkspaceProps} from '../pages/Workspace';
import {deviceKind,permissionState,pushConfig,subscribeDevice,type DeviceKind} from '../lib/push';

const SNOOZE_KEY='fio-notify-snooze';
const SYNC_KEY='fio-notify-sync';
const today=()=>new Date().toISOString().slice(0,10);

// Pede para ativar os avisos.
// Dono e barbeiro: obrigatorio (tela cheia ate ativar).
// Cliente: tela na primeira vez e depois uma faixa fixa ate ativar.
export function NotificationGate(p:WorkspaceProps){
 const {t}=useI18n();
 const shopId=p.data.shop.id,staff=p.data.membership.role!=='CLIENT';
 const [state,setState]=useState(permissionState());
 const [configured,setConfigured]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [snoozed,setSnoozed]=useState(()=>{try{return Boolean(localStorage.getItem(`${SNOOZE_KEY}:${shopId}`));}catch{return false;}});
 const [steps,setSteps]=useState(false);
 const device:DeviceKind=deviceKind();

 useEffect(()=>{let alive=true;void pushConfig(shopId).then(c=>{if(alive)setConfigured(c.configured);}).catch(()=>{});return()=>{alive=false;};},[shopId]);

 // Volta para o app depois de mexer nos ajustes do celular: confere de novo.
 const recheck=useCallback(()=>setState(permissionState()),[]);
 useEffect(()=>{
  const onVisible=()=>{if(document.visibilityState==='visible')recheck();};
  document.addEventListener('visibilitychange',onVisible);window.addEventListener('focus',recheck);
  return()=>{document.removeEventListener('visibilitychange',onVisible);window.removeEventListener('focus',recheck);};
 },[recheck]);

 // Permissao ja dada: registra o aparelho em silencio (uma vez por dia).
 useEffect(()=>{
  if(!configured||state!=='granted')return;
  const key=`${SYNC_KEY}:${shopId}`;
  try{if(localStorage.getItem(key)===today())return;}catch{/* segue */}
  void subscribeDevice(shopId,false).then(ok=>{if(ok)try{localStorage.setItem(key,today());}catch{/* ok */}}).catch(()=>{});
 },[configured,state,shopId]);

 if(p.demo||!configured||state==='granted')return null;

 async function activate(){
  setBusy(true);setError('');
  try{
   const ok=await subscribeDevice(shopId,true);
   setState(permissionState());
   if(ok){try{localStorage.setItem(`${SYNC_KEY}:${shopId}`,today());}catch{/* ok */}p.notify(t('notifyGate.done'));}
   else if(permissionState()==='denied')setSteps(true);
  }catch{setError(t('notifyGate.failed'));}
  finally{setBusy(false);}
 }
 function snooze(){try{localStorage.setItem(`${SNOOZE_KEY}:${shopId}`,today());}catch{/* ok */}setSnoozed(true);}

 const blocked=state==='denied';
 const cantHere=state==='unsupported';
 const stepKey=cantHere&&device==='iphone-browser'?'iphoneInstall':device==='iphone-app'?'iphone':device==='android-app'?'androidApp':device==='android-browser'?'androidBrowser':'desktop';
 const stepList=t(`notifyGate.steps.${stepKey}`).split('|');

 const stepsBox=<ol className="notify-gate-steps">{stepList.map(s=><li key={s}>{s}</li>)}</ol>;

 // Aparelho sem suporte e nada a fazer (ex.: navegador antigo): nao trava ninguem.
 if(cantHere&&device!=='iphone-browser')return null;

 const showFull=staff?!cantHere:!snoozed;
 if(showFull)return <div className="notify-gate" role="dialog" aria-modal="true" aria-labelledby="notify-gate-title">
  <div className="notify-gate-card">
   {!staff&&<button className="icon-button notify-gate-close" aria-label={t('notifyGate.later')} onClick={snooze}><X size={18}/></button>}
   <span className={'notify-gate-icon'+(blocked?' is-off':'')}>{blocked?<BellOff size={30}/>:<BellRing size={30}/>}</span>
   <h2 id="notify-gate-title">{blocked?t('notifyGate.blockedTitle'):cantHere?t('notifyGate.installTitle'):t('notifyGate.title')}</h2>
   <p>{staff?t('notifyGate.staffWhy'):t('notifyGate.clientWhy')}</p>
   {!blocked&&!cantHere&&<ul className="notify-gate-list">
    <li>{staff?t('notifyGate.staff1'):t('notifyGate.client1')}</li>
    <li>{staff?t('notifyGate.staff2'):t('notifyGate.client2')}</li>
    <li>{staff?t('notifyGate.staff3'):t('notifyGate.client3')}</li>
   </ul>}
   {(blocked||cantHere||steps)&&<><strong className="notify-gate-how">{t('notifyGate.howTo')}</strong>{stepsBox}</>}
   {error&&<p className="form-error" role="alert">{error}</p>}
   {blocked?<button className="primary" onClick={recheck}>{t('notifyGate.recheck')}</button>
    :cantHere?null
    :<button className="primary" disabled={busy} onClick={()=>void activate()}><BellRing size={17}/>{busy?t('notifyGate.activating'):t('notifyGate.activate')}</button>}
   {staff&&<small className="notify-gate-note">{t('notifyGate.staffRequired')}</small>}
   {!staff&&<button className="secondary notify-gate-later" onClick={snooze}>{t('notifyGate.later')}</button>}
  </div>
 </div>;

 // Cliente que deixou para depois: faixa fixa lembrando.
 return <>
  <aside className="notify-gate-banner" role="status">
   <BellOff size={16}/>
   <span>{t('notifyGate.banner')}</span>
   <button onClick={()=>blocked||cantHere?setSteps(true):void activate()} disabled={busy}>{blocked||cantHere?t('notifyGate.seeHow'):t('notifyGate.activateShort')}</button>
  </aside>
  {steps&&<div className="notify-gate" role="dialog" aria-modal="true" aria-labelledby="notify-steps-title">
   <div className="notify-gate-card">
    <button className="icon-button notify-gate-close" aria-label={t('notifyGate.close')} onClick={()=>setSteps(false)}><X size={18}/></button>
    <span className="notify-gate-icon is-off"><BellOff size={30}/></span>
    <h2 id="notify-steps-title">{cantHere?t('notifyGate.installTitle'):t('notifyGate.blockedTitle')}</h2>
    <strong className="notify-gate-how">{t('notifyGate.howTo')}</strong>
    {stepsBox}
    {!cantHere&&<button className="primary" onClick={()=>{recheck();setSteps(false);}}>{t('notifyGate.recheck')}</button>}
   </div>
  </div>}
 </>;
}
