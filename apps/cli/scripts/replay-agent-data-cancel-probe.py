#!/usr/bin/env python3
"""Private compiled synthetic pre-SQL barrier replay; never a product launcher."""
import argparse,errno,fcntl,hashlib,json,os,selectors,signal,stat,subprocess,time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[3]
FIXTURE=ROOT/'apps/cli/tests/typescript-host/agent-data/fixtures/agent-data-active-cancellation-rust-v1.json'
CORPUS_SHA='6dea4ee3312951ce2df150390d9966687be41ae04d02913162a4aec8521209af'
EOF_FIXTURE=FIXTURE.with_name('agent-data-eof-active-rust-v1.json')
EOF_CORPUS_SHA='9ec78d7e595219007773fc642a127c5abcb2c063bf04a2df3a95675599269f97'
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def inventory(root):
 result={}
 for p in sorted(root.rglob('*')):
  s=p.lstat();assert not stat.S_ISLNK(s.st_mode),'synthetic input symlink'
  if p.is_file():result[str(p.relative_to(root))]=[sha(p),s.st_mode,s.st_size,s.st_mtime_ns,s.st_ctime_ns]
 return result
def save(p,v):p.write_text(json.dumps(v,indent=2)+'\n')
def main():
 a=argparse.ArgumentParser();a.add_argument('--stdin-eof',action='store_true');a.add_argument('--binary',type=Path,required=True);a.add_argument('--store-root',type=Path,required=True);a.add_argument('--output',type=Path,required=True);args=a.parse_args()
 binary=args.binary.resolve();store=args.store_root.resolve();output=args.output.resolve()
 allowed=(ROOT/'.pi/rn-migration').resolve();assert store.is_relative_to(allowed) and binary.is_relative_to(allowed) and output.is_relative_to(allowed)
 assert binary.is_file() and store.is_dir() and not output.exists();output.mkdir(mode=0o700)
 fixture,corpus_sha=(EOF_FIXTURE,EOF_CORPUS_SHA) if args.stdin_eof else (FIXTURE,CORPUS_SHA)
 assert sha(fixture)==corpus_sha
 corpus=json.loads(fixture.read_bytes());expected=corpus['actual'];expected_stdout=expected['stdout_utf8'].encode()
 assert expected['stderr_utf8']=='' and expected['exit']==0 and len(corpus['requests'])==(2 if args.stdin_eof else 4)
 frames=[json.dumps(frame,ensure_ascii=False,separators=(',',':')).encode()+b'\n' for frame in corpus['requests']]
 expected_lines=expected_stdout.splitlines(keepends=True);assert len(expected_lines)==(2 if args.stdin_eof else 3)
 for i,frame in enumerate(frames,1):(output/f'input-{i:02}.ndjson').write_bytes(frame)
 before=inventory(store);binary_sha=sha(binary);save(output/'frozen-inputs.json',{'binary':str(binary),'binary_sha256':binary_sha,'store':before,'corpus_sha256':corpus_sha,'requests':[hashlib.sha256(f).hexdigest() for f in frames]})
 for repeat in (1,2):
  for fd in (198,199):
   try:fcntl.fcntl(fd,fcntl.F_GETFD)
   except OSError as e:assert e.errno==errno.EBADF
   else:raise RuntimeError('reserved diagnostic FD already occupied')
  event_r,event_w=os.pipe();release_r,release_w=os.pipe();os.dup2(release_r,198,inheritable=True);os.dup2(event_w,199,inheritable=True);os.close(release_r);os.close(event_w)
  environment={k:v for k,v in os.environ.items() if not(k.startswith('NODE_') and k!='NODE_ENV') and k not in ('OPENSSL_CONF','OPENSSL_MODULES','OPENSSL_ENGINES')}
  child=None;out=bytearray();err=bytearray();events=bytearray();lines=[];pending=bytearray();trace=[];released=False;failure=None;sel=selectors.DefaultSelector();deadline=time.monotonic()+25
  def mark(name):trace.append({'event':name,'monotonic_ns':time.monotonic_ns()})
  def pump():
   remaining=deadline-time.monotonic();assert remaining>0,'owned barrier deadline'
   for key,_ in sel.select(min(remaining,.25)):
    chunk=os.read(key.fd,65536)
    if not chunk:sel.unregister(key.fileobj);continue
    if key.data=='events':events.extend(chunk);assert len(events)<=2
    elif key.data=='stderr':err.extend(chunk);assert len(err)<=4194304
    else:
     out.extend(chunk);pending.extend(chunk);assert len(out)<=4194304
     while b'\n' in pending:
      line,_,rest=pending.partition(b'\n');pending[:]=rest;lines.append(bytes(line)+b'\n')
  def await_line(count):
   while len(lines)<count:pump()
   assert len(lines)==count and lines[-1]==expected_lines[count-1]
  def send(index):child.stdin.write(frames[index-1]);child.stdin.flush();mark('sent_frame_'+str(index))
  try:
   child=subprocess.Popen([str(binary),'--json','mcp','serve-data'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=environment,pass_fds=(198,199),start_new_session=True)
   os.close(198);os.close(199)
   for stream,name in ((child.stdout,'stdout'),(child.stderr,'stderr'),(event_r,'events')):os.set_blocking(stream if isinstance(stream,int) else stream.fileno(),False);sel.register(stream,selectors.EVENT_READ,name)
   send(1);await_line(1);send(2)
   while not events:pump()
   assert events==b'E' and len(lines)==1;mark('native_gate_entered_before_SQL')
   if args.stdin_eof:
    child.stdin.close();mark('stdin_EOF_after_store_entry')
   else:send(3)
   await_line(2);assert not released and events==b'E';mark('exact_Rust_cancel_reply_before_release')
   if args.stdin_eof:
    try:child.wait(timeout=.2)
    except subprocess.TimeoutExpired:mark('process_pending_200ms_before_release')
    else:raise AssertionError('process exited before release')
    pump();assert child.poll() is None and events==b'E' and len(lines)==2 and not err
   assert os.write(release_w,b'R')==1;released=True;os.close(release_w);release_w=None;mark('release_sent')
   while events!=b'ED':pump()
   mark('native_gate_handles_retired_NOT_TS_waiter_drain')
   if not args.stdin_eof:
    send(4);await_line(3);child.stdin.close()
   while sel.get_map():pump()
   assert child.wait(timeout=2)==0 and not err and not pending and out==expected_stdout and events==b'ED';mark('whole_transcript_exact_exit0')
  except BaseException as e:failure=type(e).__name__;raise
  finally:
   if release_w is not None:
    try:os.write(release_w,b'R')
    except OSError:pass
    os.close(release_w)
   for fd in (198,199):
    try:os.close(fd)
    except OSError:pass
   if child is not None:
    if child.poll() is None:
     try:os.killpg(child.pid,signal.SIGTERM);child.wait(timeout=2)
     except subprocess.TimeoutExpired:os.killpg(child.pid,signal.SIGKILL);child.wait(timeout=3)
    for stream in (child.stdin,child.stdout,child.stderr):
     if stream is not None and not stream.closed:stream.close()
   sel.close();os.close(event_r)
   for name,data in (('stdout',out),('stderr',err),('events',events)):(output/f'run-{repeat}.{name}').write_bytes(data)
   save(output/f'run-{repeat}-trace.json',{'events':trace,'release_sent':released,'failure':failure,'exit':child.returncode if child else None})
  assert inventory(store)==before and sha(binary)==binary_sha
 save(output/'receipt.json',{'status':'passed_synthetic_EOF_barrier_only' if args.stdin_eof else 'passed_synthetic_barrier_only','fresh_processes':2,'stdout_sha256':hashlib.sha256(expected_stdout).hexdigest(),'binary_sha256':binary_sha,'store_unchanged':True,'D_scope':'native handles retired only; root scheduler separately drains query waiters','unrun':['SQLite syscall interruption','real stores/credentials/device','other scheduler lifetime/admission profiles']})
if __name__=='__main__':main()
