// Contexto apenas de navegacao.
// O servidor continua validando a membership de verdade.

const contextKey='fio-client-shop-v1';

const routeRoot=(pathname:string,segment:string)=>
 pathname===`/${segment}`||pathname.startsWith(`/${segment}/`);

function validShop(value:string|null){
 return Boolean(value&&/^[a-z0-9-]{3,60}$/.test(value)); // nosemgrep
}

// Cada app instalado (PWA) tem a propria janela: a memoria da janela (sessionStorage)
// vem primeiro. A memoria compartilhada (localStorage) e so para quando a janela e nova,
// senao o app da Barbearia PK poderia abrir mostrando a Barbearia do Joao.
function storedClientShop(){
 try{
  if(typeof sessionStorage!=='undefined'){
   const value=sessionStorage.getItem(contextKey);
   if(validShop(value))return value!;
  }
 }catch{}

 try{
  if(typeof localStorage!=='undefined'){
   const value=localStorage.getItem(contextKey);
   if(validShop(value))return value!;
  }
 }catch{}

 return '';
}

export function clientContext(pathname:string,search:string){
 const q=new URLSearchParams(search);
 const audience=q.get('audience');

 if(
  (audience&&audience!=='client')||
  ['owner','barber','platform','acesso'].some(segment=>routeRoot(pathname,segment))
 ) return '';

 const slug=q.get('shop')||'';

 if(validShop(slug))return slug;

 if(
  audience==='client'||
  routeRoot(pathname,'client')
 ) return storedClientShop();

 return '';
}

export function rememberClientShop(slug:string){
 if(!validShop(slug))return;

 try{
  if(typeof localStorage!=='undefined')
   localStorage.setItem(contextKey,slug);
 }catch{}

 try{
  if(typeof sessionStorage!=='undefined')
   sessionStorage.setItem(contextKey,slug);
 }catch{}
}
