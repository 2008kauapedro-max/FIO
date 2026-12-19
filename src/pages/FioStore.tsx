import {useEffect,useMemo,useState} from 'react';
import {ExternalLink,ShoppingBag,Star} from 'lucide-react';
import {useI18n} from '../i18n';
import {supabase} from '../lib/api';
import type {WorkspaceProps} from './Workspace';

export type StoreProduct={id:string;name:string;category:string;description?:string|null;image_url?:string|null;price_cents?:number|null;rating?:number|null;affiliate_url:string;featured:boolean;active:boolean;sort_order:number};
export const STORE_CATEGORIES=['maquinas','laminas','cuidados','acessorios','moveis'] as const;

// FIO Store: produtos indicados pelo FIO para donos e barbeiros (links de afiliado).
export function FioStore(p:WorkspaceProps){
 const {t,formatCurrency}=useI18n();
 const [items,setItems]=useState<StoreProduct[]|null>(null);
 const [error,setError]=useState('');
 const [cat,setCat]=useState<string>('all');

 useEffect(()=>{
  if(!supabase||p.demo){setItems([]);return;}
  let alive=true;
  void supabase.from('fio_store_products').select('*').eq('active',true).order('featured',{ascending:false}).order('sort_order').order('created_at',{ascending:false})
   .then(({data,error:e})=>{if(!alive)return;if(e)setError(t('store.loadFailed'));else setItems((data??[]) as StoreProduct[]);});
  return()=>{alive=false;};
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[]);

 const cats=useMemo(()=>STORE_CATEGORIES.filter(c=>(items??[]).some(x=>x.category===c)),[items]);
 const list=(items??[]).filter(x=>cat==='all'||x.category===cat);

 return <>
  <header className="st-head">
   <span className="st-icon"><ShoppingBag size={20}/></span>
   <div><h1>FIO Store</h1><p>{t('store.subtitle')}</p></div>
  </header>
  {cats.length>1&&<div className="st-chips" role="tablist">
   <button role="tab" aria-selected={cat==='all'} className={cat==='all'?'is-active':''} onClick={()=>setCat('all')}>{t('store.all')}</button>
   {cats.map(c=><button key={c} role="tab" aria-selected={cat===c} className={cat===c?'is-active':''} onClick={()=>setCat(c)}>{t(`store.cat.${c}`)}</button>)}
  </div>}
  {error&&<p className="form-error">{error}</p>}
  {items===null?<p className="ch-empty">{t('store.loading')}</p>
   :!list.length?<p className="ch-empty">{t('store.empty')}</p>
   :<div className="st-grid">
    {list.map(x=><a key={x.id} className={'st-card'+(x.featured?' is-featured':'')} href={x.affiliate_url} target="_blank" rel="noopener noreferrer sponsored">
     <span className="st-photo">{x.image_url?<img src={x.image_url} alt="" loading="lazy" referrerPolicy="no-referrer"/>:<ShoppingBag size={28}/>}{x.featured&&<em>{t('store.featured')}</em>}</span>
     <strong>{x.name}</strong>
     <span className="st-meta">{x.rating?<><Star size={12}/>{Number(x.rating).toFixed(1)}</>:null}{x.price_cents!=null&&<b>{t('store.from')} {formatCurrency(x.price_cents/100)}</b>}</span>
     <span className="st-cta">{t('store.cta')}<ExternalLink size={13}/></span>
    </a>)}
   </div>}
  <p className="st-disclaimer">{t('store.disclaimer')}</p>
 </>;
}
