import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * The unit an abuse counter is kept for: an IPv4 address, or the /64 network of an IPv6 address (one
 * subscriber usually holds a whole /64, so per-address counting would let them rotate freely).
 * IPv4-mapped IPv6 counts as the IPv4 address. Anything else (local QA identities) is used as is.
 */
export function clientNetwork(identity) {
  const value = String(identity).slice(0, 256);
  if (isIP(value) !== 6) return value;
  const lower = value.toLowerCase().split('%')[0];
  const mapped = /^(?:0{0,4}:){0,5}(?:0{0,4}:)?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower.replace(/^::/, ''));
  if (mapped && isIP(mapped[1]) === 4) return mapped[1];
  let [head, tail = ''] = lower.split('::');
  const part = x => x ? x.split(':') : [];
  let groups = lower.includes('::') ? [...part(head), ...Array(8 - part(head).length - part(tail).length).fill('0'), ...part(tail)] : part(lower);
  // A trailing dotted IPv4 (e.g. 64:ff9b::192.0.2.1) is two groups; it only affects the low 64 bits.
  return groups.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}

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
    const key=createHmac('sha256',this.key).update(clientNetwork(identity)).digest('hex');
    if(!this.clients.has(key)&&this.clients.size>=this.maximumClients)return false;
    const count=(this.clients.get(key)||0)+1;this.clients.set(key,count);
    return count<=this.clientLimit;
  }
}

/**
 * Failed clinic-key sign-ins per client network (IPv4 address or IPv6 /64, see clientNetwork): after
 * `maximumFailures` failures inside `windowMilliseconds` the network is locked until that window ends. Keys are
 * HMACs (random per process), never the address itself; nothing is persisted.
 * Flood resistance: a locked network is never evicted to make room. When the table is full, expired entries go
 * first, then the unlocked entry with the fewest failures. If every entry is locked, new networks are refused
 * (treated as locked) until room frees up, so rotating addresses can't buy fresh tries or clear a lockout.
 */
export class SignInThrottle {
  constructor({ now=Date.now, maximumFailures=10, windowMilliseconds=15*60000, maximumClients=4096 }={}) {
    Object.assign(this,{now,maximumFailures,windowMilliseconds,maximumClients});
    this.key=randomBytes(32);this.clients=new Map();
  }
  #key(identity) { return createHmac('sha256',this.key).update(clientNetwork(identity)).digest('hex'); }
  #bucket(identity) {
    const key=this.#key(identity);
    const entry=this.clients.get(key);
    if(entry&&this.now()>=entry.until){this.clients.delete(key);return [key,undefined];}
    return [key,entry];
  }
  #locked(entry) { return entry.failures>=this.maximumFailures; }
  /** Makes room for one new network; false when every tracked network is still locked. */
  #makeRoom() {
    if(this.clients.size<this.maximumClients)return true;
    const now=this.now();
    for(const [key,entry] of this.clients)if(now>=entry.until)this.clients.delete(key);
    if(this.clients.size<this.maximumClients)return true;
    let victim;
    for(const [key,entry] of this.clients)if(!this.#locked(entry)&&(!victim||entry.failures<victim[1].failures))victim=[key,entry];
    if(!victim)return false;
    this.clients.delete(victim[0]);return true;
  }
  /** The time the oldest locked entry frees up, for a refused newcomer's Retry-After. */
  #fullUntil() { let until=Infinity; for(const entry of this.clients.values())until=Math.min(until,entry.until); return until; }
  /** Seconds until this network may try again, or 0 when it is not locked. */
  lockedFor(identity) {
    const [,entry]=this.#bucket(identity);
    if(entry)return this.#locked(entry) ? Math.ceil((entry.until-this.now())/1000) : 0;
    if(this.clients.size<this.maximumClients||this.#makeRoom())return 0;
    return Math.max(1,Math.ceil((this.#fullUntil()-this.now())/1000));
  }
  /** Records a failure; returns true when this failure locked the network. */
  fail(identity) {
    const [key,existing]=this.#bucket(identity);
    let entry=existing;
    if(!entry) {
      if(!this.#makeRoom())return false;
      entry={failures:0,until:this.now()+this.windowMilliseconds};
      this.clients.set(key,entry);
    }
    entry.failures++;
    return entry.failures===this.maximumFailures;
  }
}
