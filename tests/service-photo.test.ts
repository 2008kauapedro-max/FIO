import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';

const sql=readFileSync('supabase/migrations/20261130190000_service_images.sql','utf8');
const app=readFileSync('server/app.ts','utf8');
const onboarding=readFileSync('src/pages/OwnerOnboarding.tsx','utf8');
const workspace=readFileSync('src/pages/Workspace.tsx','utf8');
const portal=readFileSync('src/pages/PublicPortal.tsx','utf8');
const booking=readFileSync('src/components/BookingFlow.tsx','utf8');
const helper=readFileSync('src/lib/service-image.ts','utf8');

describe('foto do servico',()=>{
 it('banco guarda o caminho da foto e libera o upload so para o dono',()=>{
  expect(sql).toContain('alter table public.services add column if not exists image_path text');
  expect(sql).toContain("(logo|cover|background|service|settings-(logo|cover|background))");
  expect(sql).toContain("member_role(((storage.foldername(name))[1])::uuid)=''OWNER''");
 });
 it('upload salva na pasta da propria barbearia com nome service-<timestamp>.webp',()=>{
  expect(helper).toContain('`${shopId}/${user.id}/service-${Date.now()}.webp`');
  expect(helper).toContain("optimizeImage(file,'service')");
 });
 it('servidor recusa foto de outra barbearia',()=>{
  expect(app.match(/startsWith\(c\.shopId\+'\/'\)\)throw new ApiError\(400,'INVALID_IMAGE'/g)?.length).toBe(3);
  expect(app).toContain("select('id,name,description,duration_minutes,price_cents,image_path').eq('barbershop_id',shop.data.id).eq('active',true)");
 });
 it('previa do cliente usa a foto do servico no lugar da logo',()=>{
  expect(onboarding).toContain('services.find(s=>s.active&&s.image_path)');
  // Sem foto do servico: cartao de cor solida, sem a logo.
  expect(onboarding).toContain("{photo&&<div className=\"ob-preview-logo\"><img src={photo} alt={sample?.name??''}/></div>}");
 });
 it('foto aparece no painel, no link da barbearia e na hora de agendar',()=>{
  expect(workspace).toContain('className="service-card-photo"');
  expect(workspace).toContain('setImagePath(await uploadServiceImage(data.shop.id,file))');
  expect(portal).toContain('className="booking-service-photo"');
  expect(booking).toContain('className="booking-option-photo"');
 });
});
