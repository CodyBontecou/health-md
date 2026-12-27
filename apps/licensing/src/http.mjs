import { equalSecret, RequestLimiter } from './security.mjs';
import { LicensingError } from './service.mjs';
import { CLINIC_APP_PATH } from './clinic-web.mjs';

const response = (body, status = 200) => new Response(JSON.stringify(body), {status,headers:{
  'Content-Type':'application/json', 'Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff', 'Content-Security-Policy':"default-src 'none'",
}});

async function readObject(request) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')||'')) throw new LicensingError(415,'json_required');
  if (!request.body) throw new LicensingError(400,'invalid_request');
  const reader=request.body.getReader(), chunks=[]; let size=0;
  try {
    while(true) {
      const {done,value}=await reader.read(); if(done)break;
      size+=value.byteLength;
      if(size>16384) {await reader.cancel();throw new LicensingError(413,'request_too_large');}
      chunks.push(Buffer.from(value));
    }
    const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!value || typeof value!=='object' || Array.isArray(value))throw new Error();
    return value;
  } catch(error) {
    if(error instanceof LicensingError)throw error;
    throw new LicensingError(400,'invalid_request');
  } finally {reader.releaseLock();}
}

function fields(body, required, optional=[]) {
  const keys=Object.keys(body);
  if(!required.every(key=>keys.includes(key)) || !keys.every(key=>required.includes(key)||optional.includes(key)))throw new LicensingError(400,'invalid_request');
}

// The public clinic host (surface 'clinic') is served over HTTPS by the ingress: pin HTTPS and forbid framing.
const CLINIC_HEADERS={'Strict-Transport-Security':'max-age=31536000','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const ADMIN_ROUTES=new Set(['/v1/admin/clinic','/v1/admin/setup','/v1/admin/request','/v1/admin/invitations','/v1/admin/invitations/list','/v1/admin/memberships','/v1/admin/revoke']);

/**
 * Bearer-only fixed-path API; no cookies, CORS, health payloads, URLs or identities in logs.
 * Surfaces: 'public' (patient routes), 'control' (loopback: operator + clinic-admin routes, clinic pages),
 * 'clinic' (the public clinic host: clinic pages and clinic-admin routes only), 'all' (tests).
 * `signInThrottle` locks a client address out after repeated failed clinic-key sign-ins; `onSignIn` receives
 * only 'failed' or 'locked' (no token, no address).
 */
export function createHandler(service, { operatorToken, operatorTokens=[operatorToken], surface="all", limiter=new RequestLimiter(), clinicWeb=null, clinicWebOrigin=null, signInThrottle=null, onSignIn=()=>{} }) {
  if(!operatorTokens.length || operatorTokens.some(token=>typeof token!=="string" || !/^[A-Za-z0-9_-]{32,128}$/.test(token)))throw new Error("Operator credentials required");
  if(surface==='clinic' && (!clinicWeb || !/^https?:\/\/[^/]+$/.test(clinicWebOrigin||'')))throw new Error('Clinic surface needs its pages and origin');
  const handle=async (request, {clientIdentity="local"}={}) => {
    try {
      const url=new URL(request.url);
      if(!limiter.allow(clientIdentity))return new Response(JSON.stringify({error:'rate_limited'}),{status:429,headers:{'Content-Type':'application/json','Cache-Control':'no-store','Retry-After':'60'}});
      if(!url.search && request.method==='GET' && ['/healthz','/readyz'].includes(url.pathname)) {
        if(url.pathname==='/readyz')service.db.prepare('SELECT 1').get();
        return response({ok:true});
      }
      if(surface==='clinic' && request.method==='GET' && !url.search && url.pathname==='/')
        return new Response(null,{status:302,headers:{Location:'/clinic/','Cache-Control':'no-store'}});
      // The clinic pages are served by the control and clinic surfaces only, and call admin routes from that same origin.
      if(clinicWeb && surface!=='public' && request.method==='GET' && !url.search && clinicWeb.has(url.pathname))
        return clinicWeb.serve(url.pathname);
      // The same page for one clinic: its CSP also allows that clinic's own patient API, and nothing else.
      const clinicID=clinicWeb && surface!=='public' && request.method==='GET' && !url.search && url.pathname.match(CLINIC_APP_PATH)?.[1];
      if(clinicID) {
        const origin=service.clinicConnectOrigin(clinicID);
        return origin===undefined ? response({error:'not_found'},404) : clinicWeb.serve('/clinic/',origin);
      }
      const fromClinicWeb=clinicWebOrigin && surface!=='public' && url.pathname.startsWith('/v1/admin/') &&
        request.headers.get('origin')===clinicWebOrigin;
      if(request.headers.has('origin') && !fromClinicWeb)return response({error:'native_client_required'},403);
      if(url.search || request.method!=='POST')return response({error:'not_found'},404);
      const known=new Set(['/v2/invitations/redeem','/v2/invitations/preview','/v1/admin/clinic','/v1/admin/setup','/v1/admin/request','/v1/admin/invitations/list','/v1/sponsorship/refresh','/v1/sponsorship/selection','/v1/sponsorship/disconnect',
        '/v1/admin/invitations','/v1/admin/revoke','/v1/operator/clinics','/v1/operator/activate','/v1/operator/suspend','/v1/operator/rotate-admin','/v1/operator/erase','/v1/admin/memberships']);
      const control=url.pathname.startsWith('/v1/operator/')||url.pathname.startsWith('/v1/admin/');
      if((surface==='public'&&control)||(surface==='control'&&!control)||(surface==='clinic'&&!ADMIN_ROUTES.has(url.pathname)))return response({error:'not_found'},404);
      if(!known.has(url.pathname))return response({error:'not_found'},404);
      const bearer=request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/)?.[1];
      if(url.pathname.startsWith('/v1/operator/')) {
        if(!bearer || !operatorTokens.map(token=>equalSecret(bearer,token)).some(Boolean))throw new LicensingError(401,'unauthorized');
      } else if(url.pathname.startsWith('/v1/admin/')) {
        const wait=signInThrottle?.lockedFor(clientIdentity);
        if(wait)return new Response(JSON.stringify({error:'sign_in_locked'}),{status:429,headers:{'Content-Type':'application/json','Cache-Control':'no-store','Retry-After':String(wait)}});
        try {service.clinicAdmin(bearer);}
        catch(error) {
          if(signInThrottle && error instanceof LicensingError && error.status===401) {
            onSignIn('failed');
            // Audit row has no clinic, address or token: only that some address was locked out, and when.
            if(signInThrottle.fail(clientIdentity)){onSignIn('locked');try{service.audit('clinic_sign_in_lockout','');}catch{}}
          }
          throw error;
        }
      }
      const body=await readObject(request);
      switch(url.pathname) {
        case '/v1/operator/clinics':
          fields(body,['name','endpoint','paidThroughMilliseconds']);return response(service.provisionClinic(body),201);
        case '/v1/operator/activate':
          fields(body,['clinicID','paidThroughMilliseconds']);service.activate(body.clinicID,body.paidThroughMilliseconds);return response({ok:true});
        case '/v1/operator/suspend':
          fields(body,['clinicID']);service.suspendClinic(body.clinicID);return response({ok:true});
        case '/v1/operator/rotate-admin':
          fields(body,['clinicID']);return response(service.rotateAdmin(body.clinicID));
        case '/v1/operator/erase':
          fields(body,['clinicID']);service.eraseClinic(body.clinicID);return response({ok:true});
        case '/v1/admin/memberships':
          fields(body,['after']);return response(service.memberships(bearer,body.after));
        case '/v1/admin/invitations':
          fields(body,[],['request']);return response(service.createInvitation(bearer,body),201);
        case '/v1/admin/clinic':
          fields(body,[]);return response(service.clinicSummary(bearer));
        case '/v1/admin/setup':
          fields(body,['policy','usualRequest'],['recordURL']);return response(service.setup(bearer,body));
        case '/v1/admin/request':
          fields(body,['reference','request']);return response(service.setRequest(bearer,body));
        case '/v1/admin/invitations/list':
          fields(body,[]);return response(service.invitations(bearer));
        case '/v2/invitations/preview':
          fields(body,['invitationCode']);return response(service.preview(body));
        case '/v1/admin/revoke':
          fields(body,['sponsorshipID']);service.revoke(bearer,body.sponsorshipID);return response({ok:true});
        case '/v2/invitations/redeem':
          fields(body,['invitationCode','installationID','enrollmentSecret'],['expectedPolicyVersion']);return response(service.redeem(body));
        case '/v1/sponsorship/refresh':
          fields(body,['refreshToken','installationID']);return response(service.refresh(body));
        case '/v1/sponsorship/selection':
          fields(body,['refreshToken','installationID','selection']);service.select(body);return response({ok:true});
        case '/v1/sponsorship/disconnect':
          fields(body,['refreshToken','installationID']);service.disconnect(body);return response({ok:true});
      }
    } catch(error) {
      return error instanceof LicensingError ? response({...error.details,error:error.code},error.status) : response({error:'internal_error'},500);
    }
  };
  if(surface!=='clinic')return handle;
  return async (request,context) => {
    const result=await handle(request,context);
    for(const [name,value] of Object.entries(CLINIC_HEADERS))result.headers.set(name,value);
    const csp=result.headers.get('content-security-policy');
    if(csp && !csp.includes('frame-ancestors'))result.headers.set('Content-Security-Policy',`${csp}; frame-ancestors 'none'`);
    return result;
  };
}
