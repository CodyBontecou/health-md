import {createServer, request as upstreamRequest} from 'node:http';
import {isIP} from 'node:net';
import {CLINIC_APP_PATH} from './clinic-web.mjs';

/** Patient routes the public ingress forwards. deploy/Caddyfile `@public` must list the same set (tested). */
export const PATIENT_ROUTES=Object.freeze(['/v2/invitations/preview','/v2/invitations/redeem','/v1/sponsorship/refresh','/v1/sponsorship/selection','/v1/sponsorship/disconnect']);
export const HEALTH_ROUTES=Object.freeze(['/healthz','/readyz']);
const PATIENTS=new Set(PATIENT_ROUTES);
export const CLINIC_PAGES=new Set(['/','/clinic/','/clinic/index.html','/clinic/app.js','/clinic/styles.css','/clinic/vendor/toqr.mjs','/clinic/data-types.json','/clinic/fonts/atkinson-next.woff2','/clinic/fonts/atkinson-next-ext.woff2','/clinic/fonts/OFL.txt']);
export const CLINIC_ROUTES=new Set(['/v1/admin/clinic','/v1/admin/setup','/v1/admin/request','/v1/admin/invitations','/v1/admin/invitations/list','/v1/admin/memberships','/v1/admin/revoke']);
const HEALTH=new Set(HEALTH_ROUTES);

/**
 * Only this port is exposed by Fly Proxy; backend/admin listeners stay on loopback.
 * Routing is by Host: `clinicHost` (when set) reaches only the clinic listener (pages, clinic-admin routes, health);
 * every other host reaches only the patient routes. Operator routes are never forwarded.
 * `clientIP` reads Fly Proxy's Fly-Client-IP; local QA may pass the socket address instead. Never X-Forwarded-For.
 */
export function createFlyIngress({issuer, ingressKey, backendPort=8792, clinicHost, clinicBackendPort=8794, operationalHealth=()=>true,
  clientIP=req=>req.headers['fly-client-ip']}) {
  const expectedHost=new URL(issuer).host;
  const server=createServer({maxHeaderSize:8192},async(req,res)=>{
    const finish=(status)=>{res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify({ok:status===200}));};
    try {
      const clinic=Boolean(clinicHost)&&req.headers.host===clinicHost;
      if(!clinic&&req.method==='GET'&&req.url==='/ops/health'){finish(await operationalHealth()?200:503);return;}
      const allowed=clinic
        ? (req.method==='GET'&&(CLINIC_PAGES.has(req.url)||CLINIC_APP_PATH.test(req.url)||HEALTH.has(req.url)))||(req.method==='POST'&&CLINIC_ROUTES.has(req.url))
        : (req.method==='POST'&&PATIENTS.has(req.url))||(req.method==='GET'&&HEALTH.has(req.url));
      if(!allowed){finish(404);return;}
      const client=clientIP(req);
      if(typeof client!=='string'||!isIP(client)){finish(403);return;}
      const chunks=[];let length=0;
      for await(const chunk of req){length+=chunk.length;if(length>16384){finish(413);return;}chunks.push(chunk);}
      const headers={'Host':clinic?clinicHost:expectedHost,'X-Licensing-Ingress-Key':ingressKey,'X-Licensing-Client-IP':client,
        'Content-Type':req.headers['content-type']||'application/json'};
      if(req.headers.origin)headers.Origin=req.headers.origin;
      // Only clinic-admin calls carry a bearer (the clinic key); patient routes authenticate in their bodies.
      if(clinic&&req.method==='POST'&&typeof req.headers.authorization==='string')headers.Authorization=req.headers.authorization;
      const upstream=upstreamRequest({host:'127.0.0.1',port:clinic?clinicBackendPort:backendPort,path:req.url,method:req.method,headers},reply=>{
        res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
      });
      upstream.setTimeout(15000,()=>upstream.destroy());
      upstream.on('error',()=>{if(!res.headersSent)finish(503);else res.destroy();});
      res.on('close',()=>upstream.destroy());upstream.end(Buffer.concat(chunks));
    }catch{if(!res.headersSent)finish(400);else res.destroy();}
  });
  server.requestTimeout=10000;server.headersTimeout=5000;server.keepAliveTimeout=5000;
  // Browsers send about 16 headers and Fly Proxy adds about a dozen more. maxHeaderSize bounds the total size.
  server.maxHeadersCount=64;server.on('clientError',(_,socket)=>socket.destroy());
  return server;
}
