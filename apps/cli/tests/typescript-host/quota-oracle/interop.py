"""Bounded synthetic pipe/lock interop. No user storage discovery."""
from pathlib import Path
import argparse,hashlib,importlib.util,json,signal,time

def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def save(p,x):p.write_text(json.dumps(x,indent=2)+'\n')
def identity_line(w):
 deadline=time.monotonic()+10
 while not any('installationID' in f for f in w.frames):w.pump(deadline)
 return [line for line in w.stdout.splitlines() if 'installationID' in json.loads(line)][-1]
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--context',required=True);ap.add_argument('--output',required=True);args=ap.parse_args()
 context=json.loads(Path(args.context).read_text());B=Path(context['root']);R=Path(context['repository']);native=Path(context['native']);rust=Path(context['rust'])
 assert sha(native)==context['native_sha256'] and sha(rust)==context['rust_sha256']
 spec=importlib.util.spec_from_file_location('workers',Path(__file__).with_name('pipe_workers.py'));c=importlib.util.module_from_spec(spec);spec.loader.exec_module(c);c.B=B;c.STATE=B/'state'
 spec=importlib.util.spec_from_file_location('verify',R/'scripts/native/verify.py');v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
 out=Path(args.output);out.mkdir();rows=[]
 with v.build_lock(Path(context['queue_lock']),900):
  for slot in ['4','5']:
   root=B/'state/native-fd-check'/slot;assert not root.exists();root.mkdir(parents=True,mode=0o700)
   fdcheck=c.Worker([str(native),'fd-leak-check','fd-check',slot],out/('fd-check-'+slot))
   try:
    event=fdcheck.event('native_fd_failures_closed');assert event['injected_failures']==32;assert fdcheck.finish()==0
   finally:fdcheck.close()
  for slot in ['4','5']:
   for group,case in [('native-first','stale-prune'),('rust-first','active-holder')]:
    root=B/'state'/case/slot;assert not root.exists();root.mkdir(mode=0o700);d=out/(slot+'-'+group);d.mkdir();workers=[]
    try:
     save(d/'before.json',c.inventory(root))
     if group=='native-first':
      n=c.Worker([str(native),'publish',group,slot],d/'native');workers.append(n);n.event('native_lease_ready');candidate=identity_line(n);_,lease=c.state_at_lease(root,{'candidate_utf8':candidate.decode()});save(d/'native-lease.json',lease)
      r=c.Worker([str(rust),case,slot],d/'rust');workers.append(r);r.event('candidate_ready');r.permit();start=time.monotonic();until=start+.250
      while time.monotonic()<until:
       r.pump(until+.100);assert r.p.poll() is None;assert not any(f.get('phase') in ['quota_lease_ready','finished'] for f in r.frames)
      assert c.try_lock(root/'.storage-quota.lock',True);save(d/'rust-timed-no-frame.json',{'requested_seconds':.250,'observed_seconds':time.monotonic()-start,'interpretation':'timed observation, not syscall-arrival barrier'})
      n.permit();assert n.finish()==0;n.event('native_finished_created');winner=(root/'identity.json').read_bytes();assert winner==candidate==identity_line(n)
      event=r.event('quota_lease_ready');c.state_at_lease(root,event,existing_identity=winner);assert c.completed(r,root,event['candidate_utf8'],expected_winner=winner)==winner
     else:
      r,event=c.begin(rust,case,int(slot),d/'rust');workers.append(r);_,lease=c.state_at_lease(root,event);save(d/'rust-lease.json',lease);before=c.inventory(root)
      busy=c.Worker([str(native),'try',group,slot],d/'native-busy');workers.append(busy);busy.event('native_busy');assert busy.finish()==0;assert c.inventory(root)==before;assert c.try_lock(root/'.storage-quota.lock',True)
      winner=c.completed(r,root,event['candidate_utf8'])
      n=c.Worker([str(native),'publish',group,slot],d/'native-existing');workers.append(n);n.event('native_lease_ready');candidate=identity_line(n);c.state_at_lease(root,{'candidate_utf8':candidate.decode()},existing_identity=winner);n.permit();assert n.finish()==0;n.event('native_finished_existing');assert (root/'identity.json').read_bytes()==winner==identity_line(n)
     assert c.try_lock(root/'.storage-quota.lock',False);assert not list((root/'.storage-reservations').iterdir());save(d/'after.json',c.inventory(root));rows.append({'slot':slot,'direction':group,'status':'passed','winner_sha256':hashlib.sha256(winner).hexdigest()})
    finally:
     for w in workers:w.close()
     save(out/'progress.json',{'completed':rows})
 save(out/'receipt.json',{'status':'passed_closed_actual_Rust_native_interop_only','cases':rows,'native_binary_sha256':sha(native),'rust_binary_sha256':sha(rust),'normalization':'NONE','not_qualified':['Lifecycle accounting/free-space floor/limits','Other reservation classes/stale pruning','Replacement quota adapter/production/signing/otherOS']})
def interrupted(signum, frame):
 raise SystemExit('Synthetic qualification interrupted')
if __name__=='__main__':
 signal.signal(signal.SIGTERM, interrupted)
 main()
