"""Bounded synthetic fcntl owner harness; only --coordinator-run-go executes fixtures."""
from pathlib import Path
import argparse,base64,errno,fcntl,hashlib,json,os,selectors,signal,stat,subprocess,sys,time,uuid
B=Path(__file__).resolve().parent;STATE=B/'state'
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def save(p,x):p.write_text(json.dumps(x,indent=2)+'\n')
def inventory(root):
 rows={}
 for p in [root,*sorted(root.rglob('*'))]:
  m=p.lstat();row={'mode':stat.S_IMODE(m.st_mode),'uid':m.st_uid,'gid':m.st_gid,'bytes':m.st_size,'inode':m.st_ino,'device':m.st_dev,'nlink':m.st_nlink,'mtime_ns':m.st_mtime_ns}
  if stat.S_ISLNK(m.st_mode):row['symlink_target']=os.readlink(p)
  elif stat.S_ISREG(m.st_mode):assert m.st_size<=65536;row['sha256']=sha(p)
  rows[str(p.relative_to(root))]=row
 return rows
class Worker:
 def __init__(self,argv,out):
  self.outdir=out;out.mkdir();self.stdout=bytearray();self.stderr=bytearray();self.pending=bytearray();self.frames=[];self.q=selectors.DefaultSelector()
  self.p=subprocess.Popen(argv,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
  for stream,kind in [(self.p.stdout,'stdout'),(self.p.stderr,'stderr')]:self.q.register(stream,selectors.EVENT_READ,kind)
 def pump(self,deadline):
  left=deadline-time.monotonic();assert left>0,'Owned synthetic worker deadline'
  for key,_ in self.q.select(min(.1,left)):
   raw=os.read(key.fd,65536)
   if not raw:self.q.unregister(key.fileobj);continue
   target=self.stdout if key.data=='stdout' else self.stderr;target.extend(raw);assert len(target)<=1048576
   if key.data=='stdout':
    self.pending.extend(raw)
    while b'\n' in self.pending:
     line,_,rest=self.pending.partition(b'\n');self.pending=bytearray(rest);self.frames.append(json.loads(line))
 def event(self,phase):
  end=time.monotonic()+15
  while not any(x.get('phase')==phase for x in self.frames):
   self.pump(end)
   assert self.p.poll() is None or self.q.get_map(),'Owned child ended before expected frame'
  return next(x for x in self.frames if x.get('phase')==phase)
 def permit(self):self.p.stdin.write(b'P');self.p.stdin.flush()
 def finish(self):
  end=time.monotonic()+15
  while self.p.poll() is None or self.q.get_map():self.pump(end)
  assert not self.pending;return self.p.wait(timeout=1)
 def close(self):
  if self.p.poll() is None:
   self.p.kill()
   self.p.wait(timeout=5)
  end=time.monotonic()+5
  try:
   while self.q.get_map():self.pump(end)
  finally:
   (self.outdir/'stdout.ndjson').write_bytes(self.stdout);(self.outdir/'stderr.bin').write_bytes(self.stderr)
   save(self.outdir/'process.json',{'pid':self.p.pid,'argv':self.p.args,'exit':self.p.returncode,'frames':self.frames,'stdout_sha256':hashlib.sha256(self.stdout).hexdigest(),'stderr_sha256':hashlib.sha256(self.stderr).hexdigest()})
   for p in [self.p.stdin,self.p.stdout,self.p.stderr]:p.close()
   self.q.close()
def try_lock(path,held):
 with path.open('r+b') as f:
  try:fcntl.flock(f.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
  except BlockingIOError:return held
  else:fcntl.flock(f.fileno(),fcntl.LOCK_UN);return not held

def state_at_lease(root,event,old_names=(),existing_identity=None):
 quota=root/'.storage-quota.lock';assert try_lock(quota,True)
 if existing_identity is None:assert not (root/'identity.json').exists()
 else:assert (root/'identity.json').read_bytes()==existing_identity
 assert not list(root.glob('.identity.*.tmp'))
 entries=list((root/'.storage-reservations').iterdir());fresh=[p for p in entries if p.name not in old_names];assert len(fresh)==1
 p=fresh[0];m=p.lstat();assert stat.S_ISREG(m.st_mode) and stat.S_IMODE(m.st_mode)==0o600 and m.st_size==len(event['candidate_utf8'].encode()) and m.st_size<=65536
 assert p.name.endswith('--global--ordinary') and try_lock(p,True)
 token=p.name.removesuffix('--global--ordinary');assert str(uuid.UUID(token))==token and uuid.UUID(token).version==4
 return p,inventory(root)
def begin(binary,case,slot,out):
 w=Worker([str(binary),case,str(slot)],out)
 try:
  event=w.event('candidate_ready');w.permit();lease=w.event('quota_lease_ready');assert event['candidate_utf8']==lease['candidate_utf8'];return w,lease
 except BaseException:
  w.close();raise

def completed(w,root,candidate,expected_winner=None):
 w.permit();assert w.finish()==0;done=w.event('finished');assert done['status']=='success';raw=(root/'identity.json').read_bytes();expected=candidate.encode() if expected_winner is None else expected_winner;assert raw==expected==done['returned_identity_utf8'].encode();assert base64.b64decode(done['file_base64'])==raw;assert done['file_sha256']==sha(root/'identity.json');assert not w.stderr;return raw

def holder(path):
 assert path.is_relative_to(STATE) and '..' not in path.parts and path.name.endswith('--global--ordinary')
 assert not path.is_symlink() and path.resolve(strict=True).is_relative_to(STATE.resolve(strict=True))
 with path.open('r+b') as f:
  fcntl.flock(f.fileno(),fcntl.LOCK_EX);print(json.dumps({'phase':'holder_ready'}),flush=True);assert sys.stdin.buffer.read(1)==b'P';fcntl.flock(f.fileno(),fcntl.LOCK_UN)
