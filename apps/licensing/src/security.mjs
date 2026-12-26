import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function equalSecret(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const digest=value=>createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left),digest(right));
}

/** Bounded, process-local abuse counters. No address, token, or body is persisted/logged. */
export class RequestLimiter {
  constructor({ now=Date.now, globalLimit=600, clientLimit=60, maximumClients=4096 }={}) {
    Object.assign(this,{now,globalLimit,clientLimit,maximumClients});
    this.key=randomBytes(32);this.clients=new Map();this.minute=-1;this.total=0;
  }
  allow(identity) {
    const minute=Math.floor(this.now()/60000);
    if(minute!==this.minute) {this.minute=minute;this.total=0;this.clients.clear();}
    if(++this.total>this.globalLimit)return false;
    const key=createHmac('sha256',this.key).update(String(identity).slice(0,256)).digest('hex');
    if(!this.clients.has(key)&&this.clients.size>=this.maximumClients)return false;
    const count=(this.clients.get(key)||0)+1;this.clients.set(key,count);
    return count<=this.clientLimit;
  }
}

/**
 * Failed clinic-key sign-ins per client address: after `maximumFailures` failures inside `windowMilliseconds`
 * the address is locked until that window ends. Keys are HMACs of the address (random per process), never the
 * address itself; nothing is persisted. When full, the oldest bucket is dropped (each address is still capped).
 */
export class SignInThrottle {
  constructor({ now=Date.now, maximumFailures=10, windowMilliseconds=15*60000, maximumClients=4096 }={}) {
    Object.assign(this,{now,maximumFailures,windowMilliseconds,maximumClients});
    this.key=randomBytes(32);this.clients=new Map();
  }
  #bucket(identity) {
    const key=createHmac('sha256',this.key).update(String(identity).slice(0,256)).digest('hex');
    const entry=this.clients.get(key);
    if(entry&&this.now()>=entry.until){this.clients.delete(key);return [key,undefined];}
    return [key,entry];
  }
  /** Seconds until this address may try again, or 0 when it is not locked. */
  lockedFor(identity) {
    const [,entry]=this.#bucket(identity);
    return entry&&entry.failures>=this.maximumFailures ? Math.ceil((entry.until-this.now())/1000) : 0;
  }
  /** Records a failure; returns true when this failure locked the address. */
  fail(identity) {
    const [key,existing]=this.#bucket(identity);
    const entry=existing||{failures:0,until:this.now()+this.windowMilliseconds};
    if(!existing) {
      if(this.clients.size>=this.maximumClients)this.clients.delete(this.clients.keys().next().value);
      this.clients.set(key,entry);
    }
    entry.failures++;
    return entry.failures===this.maximumFailures;
  }
}
