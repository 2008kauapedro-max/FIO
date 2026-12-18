import {useState} from 'react';
import {useI18n} from '../i18n';
import {api,supabase} from '../lib/api';
import type {WorkspaceProps} from '../pages/Workspace';

// "Excluir minha conta": cliente e profissional sao excluidos na hora;
// dono vira pedido para a plataforma (precisa encerrar barbearia e assinatura).
export function DeleteAccountCard(p:WorkspaceProps){
 const {t}=useI18n();
 const owner=p.data.membership.role==='OWNER';
 const [open,setOpen]=useState(false),[typed,setTyped]=useState(''),[reason,setReason]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[requested,setRequested]=useState(false);

 async function confirm(){
  setBusy(true);setError('');
  try{
   if(p.demo)throw Error(t('deleteAccount.demo'));
   const r=await api<{result:'deleted'|'requested'}>('/account/delete',p.data.shop.id,{confirm:'EXCLUIR',reason});
   if(r.result==='deleted'){p.notify(t('deleteAccount.deleted'));await supabase?.auth.signOut();return;}
   setRequested(true);
  }catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }

 return <section className="settings-card settings-danger-zone">
  <div className="section-title"><h2>{t('settings.deleteAccount')}</h2><span className="muted">{t('settings.permanent')}</span></div>
  <p className="muted">{owner?t('deleteAccount.ownerText'):t('deleteAccount.text')}</p>
  <button className="danger" type="button" onClick={()=>{setOpen(true);setTyped('');setError('');setRequested(false);}}>{t('settings.deleteAccount')}</button>
  {open&&<div className="notify-gate" role="dialog" aria-modal="true" aria-labelledby="delete-account-title">
   <div className="notify-gate-card">
    {requested?<>
     <h2 id="delete-account-title">{t('deleteAccount.requestedTitle')}</h2>
     <p>{t('deleteAccount.requestedText')}</p>
     <button className="primary" onClick={()=>setOpen(false)}>{t('deleteAccount.ok')}</button>
    </>:<>
     <h2 id="delete-account-title">{t('deleteAccount.confirmTitle')}</h2>
     <ul className="delete-account-list">
      {(owner?t('deleteAccount.ownerWhat'):t('deleteAccount.what')).split('|').map(s=><li key={s}>{s}</li>)}
     </ul>
     <label className="field">{t('deleteAccount.reason')}<textarea rows={2} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>
     <label className="field">{t('deleteAccount.typeToConfirm')}<input value={typed} autoCapitalize="characters" autoComplete="off" onChange={e=>setTyped(e.target.value.toUpperCase())} placeholder="EXCLUIR"/></label>
     {error&&<p className="form-error" role="alert">{error}</p>}
     <button className="danger" disabled={busy||typed.trim()!=='EXCLUIR'} onClick={()=>void confirm()}>{busy?t('deleteAccount.deleting'):owner?t('deleteAccount.requestAction'):t('deleteAccount.action')}</button>
     <button className="secondary" onClick={()=>setOpen(false)}>{t('deleteAccount.cancel')}</button>
    </>}
   </div>
  </div>}
 </section>;
}
