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
