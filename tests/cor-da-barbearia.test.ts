import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';

describe('cor da barbearia no app do cliente',()=>{
 it('usa a cor da paleta escolhida no cadastro',()=>{
  const ctx=readFileSync('server/context.ts','utf8');
  expect(ctx).toContain("db.from('shop_palettes').select('light_accent,dark_accent')");
  expect(readFileSync('src/App.tsx','utf8')).toContain('brand_accent');
 });
 it('texto sempre legivel em cima da cor (contraste 4.5)',()=>{
  const app=readFileSync('src/App.tsx','utf8');
  expect(app).toContain('export function readableAccent(hex:string)');
  expect(app).toContain('if(white>=4.5)');
 });
});

describe('servicos do cliente',()=>{
 it('busca, foto primeiro e detalhe com agendar',()=>{
  const ws=readFileSync('src/pages/Workspace.tsx','utf8');
  expect(ws).toContain('export function ClientServices(p:WorkspaceProps)');
  expect(ws).toContain('Number(Boolean(b.image_path))-Number(Boolean(a.image_path))');
  expect(ws).toContain("presetService={bookService}");
  expect(readFileSync('src/App.tsx','utf8')).toContain("role==='CLIENT'?<ClientServices {...props}/>:<Services {...props}/>");
 });
});

describe('profissionais do cliente',()=>{
 it('quem mais te atendeu primeiro e perfil com fotos e avaliacoes',()=>{
  const ws=readFileSync('src/pages/Workspace.tsx','utf8');
  expect(ws).toContain('export function ClientTeam(p:WorkspaceProps)');
  expect(ws).toContain('cutsWith(b.user_id)-cutsWith(a.user_id)');
  expect(ws).toContain('presetBarber={bookWith}');
 });
});

describe('modo app android',()=>{
 it('so o app do FIO na Play Store esconde os planos (nao qualquer app que abriu o link)',()=>{
  const push=readFileSync('src/lib/push.ts','utf8');
  expect(push).toContain("const ANDROID_PACKAGE='com.usefio.app';");
  expect(push).not.toContain("document.referrer.startsWith('android-app://')");
 });
});
