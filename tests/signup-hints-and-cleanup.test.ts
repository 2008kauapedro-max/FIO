import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';

describe('cadastro',()=>{
 it('explica que o Google e para Gmail e lembra do spam',()=>{
  const auth=readFileSync('src/pages/Auth.tsx','utf8');
  const dict=readFileSync('src/i18n/dictionaries.ts','utf8');
  expect(auth).toContain("<p className=\"auth-google-hint\">{t('auth.googleHint')}</p>");
  expect(dict).toContain('Olhe no lixo eletrônico ou spam.');
 });
});

describe('script de limpeza',()=>{
 const sql=readFileSync('scripts/limpeza/2-apagar-tudo-menos-admin.sql','utf8');
 it('roda tudo numa transacao e para se nao houver administrador',()=>{
  expect(sql).toContain('begin;');
  expect(sql).toContain('commit;');
  expect(sql).toContain("raise exception 'Nenhuma conta de administrador ativa encontrada. Nada foi apagado.'");
 });
 it('mantem as contas de administrador da plataforma',()=>{
  expect(sql).toContain('where not exists(select 1 from public.platform_admins pa where pa.user_id=u.id and pa.active)');
 });
});
