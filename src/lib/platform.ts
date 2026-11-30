export type ClientPlatform='android'|'iphone'|'windows'|'mac'|'other';

// Detecta o aparelho para destacar a forma certa de instalar o app.
export function detectClientPlatform():ClientPlatform{
 if(typeof navigator==='undefined')return 'other';
 const ua=navigator.userAgent.toLowerCase();
 const iPadDesktop=navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1;
 if(/iphone|ipad|ipod/.test(ua)||iPadDesktop)return 'iphone';
 if(/android/.test(ua))return 'android';
 if(/windows/.test(ua))return 'windows';
 if(/macintosh|mac os x/.test(ua))return 'mac';
 return 'other';
}
