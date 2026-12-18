// Alarme de erros: avisa o painel da plataforma quando a tela de alguem quebra,
// e conserta sozinho o caso mais comum (versao nova publicada com a tela antiga aberta).
const sent=new Set<string>();
let count=0;
const RELOAD_KEY='fio-chunk-reload';

const IGNORE=[/ResizeObserver loop/i,/^Script error\.?$/i,/Failed to fetch$/i,/^Load failed$/i,/NetworkError/i,/AbortError/i,/The operation was aborted/i,/Non-Error promise rejection/i];
const CHUNK=/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed|Unable to preload CSS/i;

function role(){const first=location.pathname.split('/')[1]||'';return ['owner','barber','client','platform'].includes(first)?first.toUpperCase():'';}

// Versao antiga aberta pedindo arquivo que nao existe mais: recarrega uma vez e pronto.
export function healChunkError(message:string){
 if(!CHUNK.test(message))return false;
 try{
  const last=Number(sessionStorage.getItem(RELOAD_KEY)||0);
  if(Date.now()-last<60_000)return false;
  sessionStorage.setItem(RELOAD_KEY,String(Date.now()));
 }catch{/* sem sessionStorage: recarrega mesmo assim */}
 location.reload();
 return true;
}

export function reportError(error:unknown,where=location.pathname){
 const message=(error instanceof Error?`${error.name}: ${error.message}`:String(error??'')).slice(0,600);
 if(!message||IGNORE.some(r=>r.test(message)))return;
 if(healChunkError(message))return;
 if(!import.meta.env.PROD||!navigator.onLine)return;
 const key=message+'|'+where;
 if(sent.has(key)||count>=5)return;
 sent.add(key);count+=1;
 try{
  void fetch('/api/public/client-error',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},body:JSON.stringify({message,where:where.slice(0,300),role:role()})}).catch(()=>undefined);
 }catch{/* nunca atrapalha o usuario */}
}

export function installErrorReporting(){
 window.addEventListener('error',e=>reportError(e.error??e.message));
 window.addEventListener('unhandledrejection',e=>reportError(e.reason));
}
