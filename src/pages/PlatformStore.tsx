import {useEffect,useState,type FormEvent} from 'react';
import {Eye,EyeOff,Pencil,Plus,Star,Trash2} from 'lucide-react';
import {supabase} from '../lib/api';
import {STORE_CATEGORIES,type StoreProduct} from './FioStore';

const CAT_LABEL:Record<string,string>={maquinas:'Máquinas',laminas:'Lâminas e navalhas',cuidados:'Cuidados',acessorios:'Acessórios',moveis:'Móveis'};
type Draft={id?:string;name:string;category:string;description:string;image_url:string;price:string;rating:string;affiliate_url:string;featured:boolean;active:boolean;sort_order:string};
const empty:Draft={name:'',category:'maquinas',description:'',image_url:'',price:'',rating:'',affiliate_url:'',featured:false,active:true,sort_order:'0'};

// Painel da plataforma: cadastrar os produtos da FIO Store (links de afiliado).
export function PlatformStore(){
 const [items,setItems]=useState<StoreProduct[]>([]);
 const [draft,setDraft]=useState<Draft|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function load(){
  if(!supabase)return;
  const {data,error:e}=await supabase.from('fio_store_products').select('*').order('featured',{ascending:false}).order('sort_order').order('created_at',{ascending:false});
  if(e)setError('Não foi possível carregar. Confira se a atualização do banco da loja foi rodada.');else setItems((data??[]) as StoreProduct[]);
 }
 useEffect(()=>{void load();},[]);

 function edit(x:StoreProduct){setDraft({id:x.id,name:x.name,category:x.category,description:x.description??'',image_url:x.image_url??'',price:x.price_cents!=null?String(x.price_cents/100).replace('.',','):'',rating:x.rating!=null?String(x.rating):'',affiliate_url:x.affiliate_url,featured:x.featured,active:x.active,sort_order:String(x.sort_order)});}

 async function save(e:FormEvent){
  e.preventDefault();if(!draft||!supabase)return;
  const price=draft.price.trim()?Math.round(Number(draft.price.replace(/\./g,'').replace(',','.'))*100):null;
  const rating=draft.rating.trim()?Number(draft.rating.replace(',','.')):null;
  if(!/^https:\/\//.test(draft.affiliate_url.trim())){setError('O link de afiliado precisa começar com https://');return;}
  if(draft.image_url.trim()&&!/^https:\/\//.test(draft.image_url.trim())){setError('O link da foto precisa começar com https://');return;}
  if(price!==null&&!Number.isFinite(price)){setError('Preço inválido.');return;}
  if(rating!==null&&(!Number.isFinite(rating)||rating<0||rating>5)){setError('A nota vai de 0 a 5.');return;}
  setBusy(true);setError('');
  const row={name:draft.name.trim(),category:draft.category,description:draft.description.trim()||null,image_url:draft.image_url.trim()||null,price_cents:price,rating,affiliate_url:draft.affiliate_url.trim(),featured:draft.featured,active:draft.active,sort_order:Number(draft.sort_order)||0,updated_at:new Date().toISOString()};
  const r=draft.id?await supabase.from('fio_store_products').update(row).eq('id',draft.id):await supabase.from('fio_store_products').insert(row);
  setBusy(false);
  if(r.error){setError('Não foi possível salvar: confira os campos.');return;}
  setDraft(null);void load();
 }
 async function toggle(x:StoreProduct){if(!supabase)return;await supabase.from('fio_store_products').update({active:!x.active,updated_at:new Date().toISOString()}).eq('id',x.id);void load();}
 async function remove(x:StoreProduct){if(!supabase||!window.confirm(`Apagar "${x.name}" da loja?`))return;await supabase.from('fio_store_products').delete().eq('id',x.id);void load();}
 const set=(k:keyof Draft)=>(e:{target:{value:string}})=>setDraft(d=>d&&{...d,[k]:e.target.value});

 return <>
  <header className="pf-heading"><div><h1>FIO Store</h1><p>Produtos indicados para donos e barbeiros, com seus links de afiliado do Mercado Livre.</p></div><button className="primary" onClick={()=>{setDraft({...empty});setError('');}}><Plus size={16}/>Novo produto</button></header>
  {error&&!draft&&<p className="form-error">{error}</p>}
  <div className="pst-list">
   {items.map(x=><div key={x.id} className={'pst-row'+(x.active?'':' is-off')}>
    <span className="pst-img">{x.image_url?<img src={x.image_url} alt="" referrerPolicy="no-referrer"/>:null}</span>
    <div className="pst-info"><strong>{x.featured&&<Star size={13}/>}{x.name}</strong><small>{CAT_LABEL[x.category]??x.category}{x.price_cents!=null?` · R$ ${(x.price_cents/100).toFixed(2).replace('.',',')}`:''}{x.active?'':' · escondido'}</small></div>
    <button className="icon-button" aria-label="Editar" onClick={()=>edit(x)}><Pencil size={16}/></button>
    <button className="icon-button" aria-label={x.active?'Esconder':'Mostrar'} onClick={()=>void toggle(x)}>{x.active?<EyeOff size={16}/>:<Eye size={16}/>}</button>
    <button className="icon-button" aria-label="Apagar" onClick={()=>void remove(x)}><Trash2 size={16}/></button>
   </div>)}
   {!items.length&&!error&&<p className="ch-empty">Nenhum produto ainda. Toque em "Novo produto".</p>}
  </div>

  {draft&&<div className="cs-sheet-backdrop" onClick={()=>setDraft(null)}>
   <form className="cs-sheet pst-form" onClick={e=>e.stopPropagation()} onSubmit={e=>void save(e)}>
    <span className="cs-sheet-grip"/>
    <h2>{draft.id?'Editar produto':'Novo produto'}</h2>
    <label className="field">Nome<input required minLength={2} maxLength={140} value={draft.name} onChange={set('name')} placeholder="Máquina de corte X"/></label>
    <label className="field">Link de afiliado (Mercado Livre)<input required value={draft.affiliate_url} onChange={set('affiliate_url')} placeholder="https://mercadolivre.com/sec/..."/></label>
    <label className="field">Link da foto<input value={draft.image_url} onChange={set('image_url')} placeholder="https://http2.mlstatic.com/....jpg"/><small>No Mercado Livre: segure o dedo na foto do produto → "Copiar endereço da imagem".</small></label>
    <div className="pst-two">
     <label className="field">Categoria<select value={draft.category} onChange={set('category')}>{STORE_CATEGORIES.map(c=><option key={c} value={c}>{CAT_LABEL[c]}</option>)}</select></label>
     <label className="field">Preço aprox. (R$)<input inputMode="decimal" value={draft.price} onChange={set('price')} placeholder="299,90"/></label>
    </div>
    <div className="pst-two">
     <label className="field">Nota (0 a 5)<input inputMode="decimal" value={draft.rating} onChange={set('rating')} placeholder="4,8"/></label>
     <label className="field">Ordem<input inputMode="numeric" value={draft.sort_order} onChange={set('sort_order')}/></label>
    </div>
    <label className="field">Descrição curta (opcional)<textarea rows={2} maxLength={400} value={draft.description} onChange={set('description')}/></label>
    <label className="pst-check"><input type="checkbox" checked={draft.featured} onChange={e=>setDraft(d=>d&&{...d,featured:e.target.checked})}/>Destaque (aparece primeiro)</label>
    <label className="pst-check"><input type="checkbox" checked={draft.active} onChange={e=>setDraft(d=>d&&{...d,active:e.target.checked})}/>Visível na loja</label>
    {error&&<p className="form-error">{error}</p>}
    <button className="primary" disabled={busy}>{busy?'Salvando…':'Salvar'}</button>
    <button type="button" className="secondary" onClick={()=>setDraft(null)}>Cancelar</button>
   </form>
  </div>}
 </>;
}
