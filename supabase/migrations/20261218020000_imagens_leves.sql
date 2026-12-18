-- Fotos mais leves e iPhone funcionando:
-- o app ja comprime tudo no celular (WebP, ou JPEG no iPhone, que nao gera WebP).
-- Aqui o servidor aceita JPEG tambem e recusa arquivo pesado demais.
do $do$
begin
 if to_regclass('storage.buckets') is null then return; end if;
 update storage.buckets set file_size_limit=524288,  allowed_mime_types=array['image/webp','image/jpeg'] where id='profile-avatars';
 update storage.buckets set file_size_limit=1048576, allowed_mime_types=array['image/webp','image/jpeg'] where id='branding-assets';
 update storage.buckets set file_size_limit=1048576, allowed_mime_types=array['image/webp','image/jpeg'] where id='feed-posts';
end
$do$;
