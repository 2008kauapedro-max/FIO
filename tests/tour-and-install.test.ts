import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';

const tour=readFileSync('src/components/GuidedTour.tsx','utf8');
const app=readFileSync('src/App.tsx','utf8');
const workspace=readFileSync('src/pages/Workspace.tsx','utf8');
const chat=readFileSync('src/components/AssistantChat.tsx','utf8');
const css=readFileSync('src/styles.css','utf8');

describe('tutorial',()=>{
 it('telas abrem no topo e o tutorial nao rola paginas para o meio',()=>{
  expect(app).toContain("useEffect(()=>{window.scrollTo({top:0,left:0,behavior:'instant'})");
  expect(tour).toContain("const PAGE_TARGETS=new Set(['overview','agenda-page','settings-page','support-page'])");
 });
 it('primeiro passo nao fala de resumo do dia vazio',()=>{
  expect(tour).toContain("t('tour.homeOwner')");
  expect(tour).not.toContain("t('tour.overviewOwner')");
 });
 it('configuracoes e ajuda aparecem no menu com a maozinha',()=>{
  expect(tour).toMatch(/target:'nav-configuracoes',[\s\S]{0,200}menu:true,\s*tap:true/);
  expect(tour).toMatch(/target:'nav-suporte',[\s\S]{0,200}menu:true,\s*tap:true/);
  expect(tour).toContain('className="fio-tour-hand"');
 });
});

describe('instalar e IA',()=>{
 it('destaca o botao do aparelho detectado',()=>{
  expect(workspace).toContain('const platform=detectClientPlatform();');
  expect(workspace).toContain("platform==='iphone'?'primary install-this-device':'secondary'");
 });
 it('bolinha da IA verde quando pronta',()=>{
  expect(css).toContain('.assistant-online i{width:7px;height:7px;background:#22c55e');
  expect(chat).toContain("'assistant-online'+(demo||!aiEnabled||error?' is-off':'')");
 });
});
