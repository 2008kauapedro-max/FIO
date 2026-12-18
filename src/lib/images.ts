export type ImagePreset='avatar'|'feed'|'logo'|'cover'|'background'|'service';

// Cada foto e reduzida e comprimida no celular antes de subir.
// maxBytes e o peso maximo final: a qualidade cai aos poucos ate caber.
const PRESETS:Record<ImagePreset,{maxWidth:number;maxHeight:number;quality:number;maxBytes:number}>={
 avatar:{maxWidth:384,maxHeight:384,quality:.8,maxBytes:60_000},
 feed:{maxWidth:1280,maxHeight:1280,quality:.78,maxBytes:280_000},
 logo:{maxWidth:640,maxHeight:640,quality:.88,maxBytes:150_000},
 cover:{maxWidth:1440,maxHeight:960,quality:.78,maxBytes:300_000},
 background:{maxWidth:1440,maxHeight:1440,quality:.74,maxBytes:300_000},
 service:{maxWidth:800,maxHeight:800,quality:.78,maxBytes:120_000}
};

const allowed=new Set(['image/jpeg','image/png','image/webp','image/heic','image/heif','']);

function encode(canvas:HTMLCanvasElement,type:string,quality:number){
 return new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('Não foi possível preparar a imagem.')),type,quality));
}

async function loadBitmap(file:File){
 if('createImageBitmap' in window){try{return await createImageBitmap(file,{imageOrientation:'from-image'});}catch{/* tenta pelo <img> */}}
 const url=URL.createObjectURL(file);
 try{
  return await new Promise<HTMLImageElement>((resolve,reject)=>{const el=new Image();el.onload=()=>resolve(el);el.onerror=()=>reject(new Error('Não foi possível abrir a imagem. Use JPG, PNG ou WebP.'));el.src=url;});
 }finally{URL.revokeObjectURL(url);}
}

function draw(source:ImageBitmap|HTMLImageElement,w:number,h:number){
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
 const ctx=canvas.getContext('2d',{alpha:true});if(!ctx)throw new Error('Não foi possível preparar a imagem.');
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(source as CanvasImageSource,0,0,w,h);
 return canvas;
}

// Safari (iPhone) nao gera WebP: devolve PNG pesado. Nesse caso usamos JPEG.
async function compress(canvas:HTMLCanvasElement,quality:number,maxBytes:number){
 let type='image/webp',q=quality,blob=await encode(canvas,type,q);
 if(blob.type!=='image/webp'){type='image/jpeg';blob=await encode(canvas,type,q);}
 while(blob.size>maxBytes&&q>.45){q=Math.round((q-.08)*100)/100;blob=await encode(canvas,type,q);}
 return blob;
}

export async function optimizeImage(file:File,preset:ImagePreset){
 if(!allowed.has(file.type))throw new Error('Use uma imagem JPG, PNG ou WebP.');
 if(file.size>25*1024*1024)throw new Error('A imagem original pode ter no máximo 25 MB.');
 const cfg=PRESETS[preset],source=await loadBitmap(file);
 const width='naturalWidth' in source?source.naturalWidth:source.width;
 const height='naturalHeight' in source?source.naturalHeight:source.height;
 if(!width||!height)throw new Error('A imagem selecionada é inválida.');
 const scale=Math.min(1,cfg.maxWidth/width,cfg.maxHeight/height);
 let w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
 let blob=await compress(draw(source,w,h),cfg.quality,cfg.maxBytes);
 // Ainda pesada mesmo com qualidade baixa: diminui o tamanho mais uma vez.
 if(blob.size>cfg.maxBytes){w=Math.max(1,Math.round(w*.8));h=Math.max(1,Math.round(h*.8));blob=await compress(draw(source,w,h),cfg.quality,cfg.maxBytes);}
 if('close' in source&&typeof source.close==='function')source.close();
 const ext=blob.type==='image/jpeg'?'jpg':'webp';
 const base=file.name.replace(/\.[^.]+$/,'').replace(/[^a-z0-9_-]+/gi,'-').slice(0,60)||'imagem';
 return new File([blob],`${base}.${ext}`,{type:blob.type||'image/webp',lastModified:Date.now()});
}

// Extensao certa para o caminho do arquivo no storage.
export const imageExt=(file:File)=>file.type==='image/jpeg'?'jpg':'webp';
