import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';

const ob=readFileSync('src/pages/OwnerOnboarding.tsx','utf8');
const app=readFileSync('src/App.tsx','utf8');
const syncpay=readFileSync('server/syncpay.ts','utf8');

describe('revisao antes de ativar',()=>{
 it('mostra as 4 partes com Editar e Esta certo',()=>{
  expect(ob).toContain("{step:1,title:t('onboarding.reviewInfo')");
  expect(ob).toContain("{step:3,title:t('onboarding.reviewHours')");
  expect(ob).toContain('onClick={()=>editSection(section.step)}');
  expect(ob).toContain("t('onboarding.reviewConfirm')");
 });
 it('mostra todos os dias, inclusive os fechados',()=>{
  expect(ob).toContain("rows:weekdays.map(([value,,longKey])=>");
  expect(ob).toContain("t('onboarding.reviewClosed')");
 });
 it('so ativa com todas as partes conferidas e editar desmarca a parte',()=>{
  // Botao nao ativa com algo faltando: mostra em vermelho e rola ate o que falta.
  expect(ob).toMatch(/if\(missingRequirements\.length>0\|\|!allConfirmed\)\{\s*setShowMissing\(true\);/);
  expect(ob).toContain("' is-missing'");
  expect(ob).toContain('setConfirmed(xs=>xs.filter(x=>x!==target))');
 });
});

describe('tela de sucesso',()=>{
 it('link, QR para baixar e onde encontrar depois',()=>{
  expect(ob).toContain('ob-success-v2');
  expect(ob).toContain("onClick={()=>void downloadQr('pdf')}");
  expect(ob).toContain("t('onboarding.successLater')");
 });
});

describe('abertura do app',()=>{
 it('uma logo so, com fade apenas na primeira vez',()=>{
  expect(app).toContain("let loadingShown=false;");
  expect(app).toContain("'fio-loading-screen fio-loading-screen--brand fio-loading-calm'+(firstShow?' is-first':'')");
  expect(app).not.toContain('className="fio-loading-progress"');
 });
});

describe('erro de cobranca',()=>{
 it('registra o motivo da recusa da SyncPay sem dados pessoais',()=>{
  expect(syncpay).toContain("evt:'syncpay_http_error'");
  expect(syncpay).toContain(".replace(/\\d{6,}/g,'<num>')");
 });
});
