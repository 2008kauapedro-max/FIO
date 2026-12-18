import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {PRIVACY_POLICY} from '../shared/legal';
import {COMPANY} from '../shared/company';
const read=(f:string)=>readFileSync(f,'utf8');

describe('alarme de erros',()=>{
 it('tela quebrada mostra mensagem amigavel e avisa o painel',()=>{
  expect(read('src/main.tsx')).toContain('<ErrorBoundary><App/><OfflineBar/></ErrorBoundary>');
  expect(read('src/main.tsx')).toContain('installErrorReporting();');
  expect(read('src/components/ErrorBoundary.tsx')).toContain('componentDidCatch(error:unknown){reportError(error);}');
  expect(read('server/app.ts')).toContain("app.post('/api/public/client-error'");
 });
 it('versao antiga aberta se conserta recarregando uma vez',()=>{
  const r=read('src/lib/error-report.ts');
  expect(r).toContain('Failed to fetch dynamically imported module');
  expect(r).toContain('Date.now()-last<60_000');
 });
 it('so o servidor grava o alarme',()=>{
  const sql=read('supabase/migrations/20261218040000_alarme_de_erros.sql');
  expect(sql).toContain('from public,anon,authenticated');
  expect(sql).toContain('to service_role');
 });
});

describe('responsavel nos termos',()=>{
 it('nome vem de um lugar so (trocar pelo CNPJ depois)',()=>{
  const text=JSON.stringify(PRIVACY_POLICY);
  expect(text).toContain(COMPANY.responsavel);
  expect(read('shared/legal.ts')).not.toContain("'Pedro Kauã");
 });
});
