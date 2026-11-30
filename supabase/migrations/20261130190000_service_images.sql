-- Foto opcional por servico (ex.: foto de uma pigmentacao), exibida para o cliente.
alter table public.services add column if not exists image_path text;
alter table public.services drop constraint if exists services_image_path_format;
alter table public.services add constraint services_image_path_format check (
 image_path is null or image_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/service-[0-9]{13}[.]webp$'
);

-- Libera o upload "service-<timestamp>.webp" na mesma pasta da logo da barbearia (somente o dono).
do $do$
begin
 if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then return; end if;
 execute 'drop policy if exists branding_assets_insert on storage.objects';
 execute 'create policy branding_assets_insert on storage.objects for insert to authenticated with check (bucket_id=''branding-assets'' and (storage.foldername(name))[1] is not null and (storage.foldername(name))[2]=auth.uid()::text and public.member_role(((storage.foldername(name))[1])::uuid)=''OWNER'' and name ~ (''^''||(storage.foldername(name))[1]||''/''||auth.uid()::text||''/(logo|cover|background|service|settings-(logo|cover|background))-[0-9]{13}[.]webp$''))';
end $do$;
