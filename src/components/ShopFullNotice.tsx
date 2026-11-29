import {useEffect,useState} from 'react';
import {api} from '../lib/api';
import {useI18n} from '../i18n';
import {WhatsAppIcon} from './WhatsAppIcon';

type Contact={name:string;phone:string;role:'OWNER'|'BARBER'};
type Contacts={shopName:string;owner:Contact|null;team:Contact[]};

export const whatsappUrl=(phone:string)=>{
 const d=phone.replace(/\D/g,'');
 return 'https://wa.me/'+(d.startsWith('55')?d:'55'+d);
};

// Mostrado ao cliente quando a barbearia atingiu o limite de clientes do plano.
// Nao fala de plano: o cliente so precisa saber que deve falar com a barbearia.
export function ShopFullNotice({slug}:{slug:string}){
 const {t}=useI18n();
 const [data,setData]=useState<Contacts|null>(null);
 const [failed,setFailed]=useState(false);
 const [showTeam,setShowTeam]=useState(false);
 useEffect(()=>{
  let active=true;
  api<Contacts>('/onboarding/shop-contacts',undefined,{slug})
   .then(r=>{if(active)setData(r);})
   .catch(()=>{if(active)setFailed(true);});
  return()=>{active=false;};
 },[slug]);
 const team=data?.team??[];
 const noOwner=Boolean(data&&!data.owner);
 return <div className="shop-full-notice" role="alert">
  <strong>{t('shopFull.title')}</strong>
  <p>{t('shopFull.desc')}</p>
  {!data&&!failed&&<p className="muted">{t('shopFull.loading')}</p>}
  {failed&&<p className="muted">{t('shopFull.noContacts')}</p>}
  {data?.owner&&<a className="primary full shop-full-whatsapp" href={whatsappUrl(data.owner.phone)} target="_blank" rel="noopener noreferrer"><WhatsAppIcon size={18}/>{t('shopFull.talkOwner')}</a>}
  {data&&(noOwner||showTeam)&&<>
   <p>{noOwner?t('shopFull.ownerMissing'):t('shopFull.teamDesc')}</p>
   {team.length?<ul className="shop-full-team">{team.map(member=><li key={member.phone}>
    <a href={whatsappUrl(member.phone)} target="_blank" rel="noopener noreferrer"><WhatsAppIcon size={16}/>{member.name}</a>
   </li>)}</ul>:<p className="muted">{t('shopFull.noContacts')}</p>}
  </>}
  {data?.owner&&!showTeam&&team.length>0&&<button type="button" className="text-button" onClick={()=>setShowTeam(true)}>{t('shopFull.cantReach')}</button>}
 </div>;
}
