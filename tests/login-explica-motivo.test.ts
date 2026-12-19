import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
const read=(f:string)=>readFileSync(f,'utf8');

describe('tela de entrar explica o motivo',()=>{
 it('consulta se o e-mail tem conta so pelo servidor, com limite',()=>{
  const app=read('server/app.ts');
  expect(app).toContain("app.post('/api/public/account-status',rateLimit('account-status',{windowMs:60_000,max:8})");
  const sql=read('supabase/migrations/20261219010000_status_da_conta.sql');
  expect(sql).toContain('from public,anon,authenticated');
  expect(sql).toContain('to service_role');
 });
 it('mostra abas e botoes de acao',()=>{
  const auth=read('src/pages/Auth.tsx');
  expect(auth).toContain('className="auth-tabs"');
  expect(auth).toContain("t('auth.status.createWithEmail')");
  expect(auth).toContain("supabase.auth.resend({type:'signup'");
 });
 it('previa do cliente usa so a foto do servico',()=>{
  const ob=read('src/pages/OwnerOnboarding.tsx');
  expect(ob).toContain("' no-photo'");
  expect(ob).not.toContain('<span>LOGO</span>');
 });
});

describe('revisao do cadastro no celular',()=>{
 it('cartoes empilhados (titulo em cima, dados embaixo, botao Esta certo visivel)',()=>{
  const css=readFileSync('src/styles.css','utf8');
  expect(css).toContain('.owner-onboarding .ob-check{display:flex!important;flex-direction:column!important');
 });
});

describe('foto do servico',()=>{
 it('dono tem permissao de salvar a foto do servico',()=>{
  expect(readFileSync('supabase/migrations/20261219020000_foto_servico_permissao.sql','utf8')).toContain('grant insert(image_path), update(image_path) on public.services to authenticated');
 });
});

describe('telas do cadastro cabem no celular',()=>{
 it('tela Tudo pronto e grades nao ficam mais largas que a tela',()=>{
  const css=readFileSync('src/styles.css','utf8');
  expect(css).toContain('.ob-success{grid-template-columns:minmax(0,1fr)!important');
  expect(css).toContain('.ob-success-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr)!important}');
 });
});
