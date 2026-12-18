import {supabase} from './api';
import {optimizeImage} from './images';

// Foto opcional do servico, guardada junto com a logo da barbearia.
export function serviceImageUrl(path?:string|null){
 const base=import.meta.env.VITE_SUPABASE_URL;
 if(!path||!base)return '';
 return `${base}/storage/v1/object/public/branding-assets/${path.split('/').map(encodeURIComponent).join('/')}`;
}

export async function uploadServiceImage(shopId:string,file:File){
 if(!supabase)throw new Error('Não foi possível enviar a imagem agora.');
 const optimized=await optimizeImage(file,'service');
 const user=(await supabase.auth.getUser()).data.user;
 if(!user)throw new Error('Entre novamente para enviar a imagem.');
 const path=`${shopId}/${user.id}/service-${Date.now()}.webp`;
 const r=await supabase.storage.from('branding-assets').upload(path,optimized,{upsert:false,contentType:optimized.type,cacheControl:'31536000'});
 if(r.error)throw r.error;
 return path;
}
