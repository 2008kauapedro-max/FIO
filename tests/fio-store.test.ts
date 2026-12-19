import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
const read=(f:string)=>readFileSync(f,'utf8');

describe('FIO Store',()=>{
 it('so admin da plataforma cadastra; donos e barbeiros veem os ativos',()=>{
  const sql=read('supabase/migrations/20261219030000_fio_store.sql');
  expect(sql).toContain("m.role in ('OWNER','BARBER')");
  expect(sql).toContain('with check((select fio_private.is_platform_admin()))');
 });
 it('aparece no menu de dono e barbeiro, com aviso de link de parceiro',()=>{
  expect(read('src/App.tsx')).toContain("{path:'/loja',label:'FIO Store',icon:ShoppingBag,roles:['OWNER','BARBER']}");
  expect(read('src/pages/FioStore.tsx')).toContain('rel="noopener noreferrer sponsored"');
  expect(read('src/i18n/dictionaries.ts')).toContain('o FIO pode receber uma comissão');
 });
 it('cartao de novidade no carrossel e fotos do Mercado Livre liberadas',()=>{
  expect(read('src/pages/Workspace.tsx')).toContain("to:`${p.base}/loja`,image:'/promo/fio-store.webp'");
  expect(read('vercel.json')).toContain('https://*.mlstatic.com');
 });
});
