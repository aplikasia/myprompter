const CACHE='mc-prompter-v55';
const CORE=['./','./index.html','./manifest.webmanifest','./icon-192-v2.png','./icon-512-v2.png','./icon-maskable-512-v2.png','./apple-touch-icon-v2.png','./config.js','./terma.html','./admin.html','./admin.webmanifest','./admin-icon-192.png','./admin-icon-512.png','./admin-icon-maskable-512.png','./admin-apple-touch-icon.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const r=e.request;if(r.method!=='GET')return;
  const u=new URL(r.url);
  if(u.origin===location.origin){
    // app sendiri: guna rangkaian dahulu supaya kemas kini cepat sampai, cache bila offline
    e.respondWith(fetch(r.url,{cache:'no-cache',credentials:'same-origin'}).then(res=>{const c=res.clone();caches.open(CACHE).then(x=>x.put(r,c));return res}).catch(()=>caches.match(r).then(m=>m||caches.match('./index.html'))));
  }else if(u.host.includes('fonts.googleapis.com')||u.host.includes('fonts.gstatic.com')||u.href.includes('@mediapipe/tasks-vision')||u.href.includes('mediapipe-models')){
    // font: cache dahulu
    e.respondWith(caches.match(r).then(m=>m||fetch(r).then(res=>{const c=res.clone();caches.open(CACHE).then(x=>x.put(r,c));return res})));
  }
});
