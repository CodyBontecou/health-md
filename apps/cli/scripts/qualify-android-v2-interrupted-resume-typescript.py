#!/usr/bin/env python3
"""Qualify the private installed interrupted Android resume with its retained native child."""

import argparse
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import hashlib
import json
import os
import platform
import shutil
import stat

ROOT=Path(__file__).resolve().parents[3]
LANE=ROOT/'.pi/rn-migration/desktop-resume-success-next/interrupted-typescript-bridge'
OWNER_LANE=ROOT/'.pi/rn-migration/desktop-resume-success-next/interrupted-installed-native'
PKG=ROOT/'packages/healthmd-typescript'
HOST=ROOT/'apps/cli/tests/typescript-host'
if not __debug__:
    raise SystemExit('Run the qualifier with Python assertions enabled')
parser=argparse.ArgumentParser(description=__doc__)
for name in ('output','native-run','node-prefix','libuv-prefix'):
    parser.add_argument('--'+name,type=Path,required=True)
options=parser.parse_args()
OUT=options.output.resolve()
SOURCE=options.native_run.resolve()
assert LANE in OUT.parents and OWNER_LANE in SOURCE.parents and not OUT.exists()
assert platform.system()=='Darwin' and platform.machine()=='arm64'
OUT.mkdir(mode=0o700)
NATIVE_DIR=SOURCE/'overlay/native-roots'
NATIVE=SOURCE/'private-install/healthmd-private-interrupted-resume-owner'
NODE_ROOT=options.node_prefix.resolve()
LIBUV=options.libuv_prefix.resolve()
NODE=NODE_ROOT/'bin/node'
NPM=NODE_ROOT/'bin/npm'
OWNER='healthmd-android-raw-interrupted-resume-owner'
FIXTURE=(SOURCE/'overlay/raw-artifact-expected.bin').read_bytes()
FRAME=(SOURCE/'overlay/pause-frame-expected.jsonl').read_bytes()
ARGV=['--json','resume','01234567-89ab-4cde-8012-3456789abcee',
      '--timeout','5','--wake-timeout','0','--format','json']
JOB=ARGV[2]
FAILED=b'healthmd: private Android raw resume unavailable\n'

def load(name,path):
    spec=spec_from_file_location(name,path)
    result=module_from_spec(spec)
    spec.loader.exec_module(result)
    return result

verify=load('verify',ROOT/'scripts/native/verify.py')
owner=load('oracle',ROOT/'apps/cli/scripts/qualify-android-v2-raw-resume-oracle.py')
support=load('old',ROOT/'apps/cli/scripts/qualify-android-v2-raw-resume-typescript.py')
source=verify.snapshot(ROOT)
env=os.environ.copy()
env.update(PATH=str(NODE_ROOT/'bin')+os.pathsep+env['PATH'],npm_config_offline='true')
digest=lambda b: hashlib.sha256(b).hexdigest()
sha=lambda p:digest(p.read_bytes())
native_receipt=json.loads((SOURCE/'receipt.json').read_bytes())
assert native_receipt['status']=='passed'
assert len(FIXTURE)==1242 and digest(FIXTURE)==owner.ARTIFACT_HASH
assert len(FRAME)==230 and digest(FRAME)=='cb9d3635e992fb41c034edb5f8323697c11184f8588182d2df82ec86fae17c03'
assert sha(NATIVE)==native_receipt['binary_sha256']
receipt={'status':'running','source':source,'checks':[],'fixture_sha256':digest(FIXTURE),'frame_sha256':digest(FRAME),
         'native_sha256':sha(NATIVE),'node_sha256':sha(NODE),'prior_native_receipt_sha256':sha(SOURCE/'receipt.json'),
         'native_libraries_sha256':{str(path):sha(path) for path in (NODE_ROOT/'lib/libnode.147.dylib', LIBUV/'lib/libuv.dylib')},
         'unrun':['Production launch, production execution lease, real OS credentials, device peers and signing']}
def save():
    (OUT/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
def run(label,args,cwd=ROOT,expected=0,runtime_env=None):
    command=list(map(str,args))
    row={'label':label,'command':command,'cwd':str(cwd)}
    receipt['checks'].append(row)
    save()
    p=owner.run_owned(command,cwd,env if runtime_env is None else runtime_env,timeout=120)
    log=OUT/(f"{len(receipt['checks']):02d}-"+label)
    log.with_suffix('.stdout').write_bytes(p.stdout)
    log.with_suffix('.stderr').write_bytes(p.stderr)
    row.update(exit=p.returncode,stdout_bytes=len(p.stdout),stdout_sha256=digest(p.stdout),stderr_sha256=digest(p.stderr))
    save()
    assert p.returncode==expected,label
    return p

def only_new(before,root):
    paths=set(root.iterdir())-before
    assert len(paths)==1
    p=paths.pop()
    assert p.resolve()==p and not p.is_symlink()
    return p
def verify_new_native(before,complete):
    p=only_new(before,NATIVE_DIR)
    assert p.name.startswith('native-interrupted-') and p.is_dir() and stat.S_IMODE(p.stat().st_mode)==0o700
    state=p/'state'
    public=state/'response-spools-v2'/JOB/'android-raw-snapshot.json'
    stored=state/'jobs-v2'/JOB/'record.json'
    j=json.loads(stored.read_bytes())
    assert (state/'identity.json').read_bytes()==(p/'before-identity.json').read_bytes()
    spool=state/'artifact-spools-v2'/JOB
    assert (spool.parent/'unrelated-synthetic/sentinel').read_bytes()==b'preserve unrelated synthetic spool'
    if complete:
        assert j['state']=='completed' and j['committed_bytes']==1242 and j['committed_partitions']==2
        assert public.read_bytes()==FIXTURE and not spool.exists()
    else:
        assert stored.read_bytes()==(p/'before-record.json').read_bytes() and j['state']=='paused'
        assert (spool/'receiver-journal.json').read_bytes()==(p/'before-journal.json').read_bytes()
        assert (spool/'partition-00000000.bin').read_bytes()==FIXTURE[:621] and (spool/'pending.partition').read_bytes()==b''
        assert not public.exists()
    q=json.loads((p/'owner-proof.json').read_bytes())
    assert q=={'version':1,'outcome':'completed' if complete else 'paused_eof',
               'nativeResumeCalls':int(complete),'memoryCredentialReads':6 if complete else 3,
               'memoryCredentialWrites':3 if complete else 2,'memoryCredentialDeletes':0}
    return {'run_root':p.name,'record_sha256':sha(stored),'proof_sha256':sha(p/'owner-proof.json')}

def build(prefix,package,mode):
    prefix.mkdir(mode=0o700)
    native,proof,include=(prefix/key for key in ['native','proof','include'])
    for p in (native,proof,include): p.mkdir(mode=0o700)
    child=native/OWNER
    shutil.copyfile(NATIVE,child)
    child.chmod(0o700)
    assert sha(child)==receipt['native_sha256']
    support.save(prefix/'package.json',{'private':True,'type':'module'})
    run(prefix.name+'-install',[NPM,'install','--offline','--ignore-scripts','--no-audit','--no-fund','--package-lock=false',package],prefix)
    installed=prefix/'node_modules/@healthmd/typescript-preview/dist/desktop'/support.MODULE
    inputs=prefix/'build'
    inputs.mkdir(mode=0o700)
    script=support.make_bootstrap(installed,inputs,NODE,run)
    old='exports.resumeFixedAndroidRawJob(globalThis.__healthmdAndroidRawResume)'
    assert script.count(old)==1
    if mode=='resume':
        script=script.replace(old,'exports.resumeFixedInterruptedAndroidRawJob(globalThis.__healthmdAndroidRawResume)')
    else:
        script=script.replace(old,'globalThis.__healthmdAndroidRawResume.readFixedInterruptedAndroidRawJob()')
    (inputs/'bootstrap-paused.cjs').write_text(script)
    run(prefix.name+'-syntax',[NODE,'--check',inputs/'bootstrap-paused.cjs'],prefix)
    assert ')HMD_JS"' not in script
    header=include/'android-raw-resume-conformance-config.h'
    header.write_text('#pragma once\n'+'\n'.join(
        f'inline constexpr char {name}[] = {json.dumps(value)};'
        for name,value in {
            'healthmd_android_raw_resume_package_root':str(prefix),
            'healthmd_android_raw_resume_oracle_sha256':receipt['native_sha256'],
            'healthmd_android_raw_resume_proof_root':str(proof),
        }.items())+'\ninline constexpr char healthmd_android_raw_resume_bootstrap[] = R"HMD_JS('+script+')HMD_JS";\n')
    binary=prefix/'healthmd'
    run(prefix.name+'-compile',['clang++','-std=c++20','-Wall','-Wextra','-Werror','-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
        '-DHEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER=1','-I'+str(include),'-isystem',NODE_ROOT/'include/node',
        '-isystem',LIBUV/'include',HOST/'android-raw-resume-launcher.cc',NODE_ROOT/'lib/libnode.147.dylib',
        LIBUV/'lib/libuv.dylib','-o',binary],prefix)
    return binary,proof

def probe(prefix,binary,proof,argv,qualified,fresh,abandon=False):
    state_before=set(NATIVE_DIR.iterdir())
    proof_before=set(proof.iterdir())
    poison=prefix/'must-not-preload.cjs'
    if not poison.exists():
        poison.write_text("throw new Error('private preload unexpectedly ran');\n")
    runtime_env={'NO_COLOR':'1','TERM':'dumb','NODE_OPTIONS':'--require='+str(poison)}
    r=run(prefix.name+('-valid' if fresh else '-rejected'),[binary,*argv],prefix,expected=0 if qualified else 1,runtime_env=runtime_env)
    assert r.stdout==(FIXTURE if qualified else b'') and r.stderr==(b'' if qualified else FAILED)
    path=only_new(proof_before,proof)
    assert path.name.startswith('host-') and stat.S_IMODE(path.stat().st_mode)==0o600
    event=json.loads(path.read_bytes())
    assert set(event)=={'node_initialized','typescript_accepted','dispatches','spawned','reaped','child_exit',
        'child_pid','node_exit','staged_bytes','release_authorized','pause_reads','resume_calls','pause_frame_bytes','abandoned'}
    assert event['node_exit']==(0 if qualified else 1 if fresh else -1)
    assert event['release_authorized'] is qualified
    assert event['node_initialized'] is fresh
    assert event['typescript_accepted'] is qualified
    assert event['pause_reads']==int(fresh) and event['resume_calls']==int(qualified)
    assert event['pause_frame_bytes']==(230 if fresh else 0)
    assert event['abandoned'] is abandon
    assert event['dispatches']==(2 if qualified else int(fresh))
    assert event['spawned']==event['reaped']==int(fresh)
    assert event['staged_bytes']==(1242 if qualified else 0)
    native=None
    if fresh:
        assert event['child_pid']>0 and event['child_exit']==0
        native=verify_new_native(state_before,qualified)
    else:
        assert set(NATIVE_DIR.iterdir())==state_before
    return {'binary_sha256':sha(binary),'proof_sha256':sha(path),'counters':event,'native':native}

try:
    with verify.build_lock(ROOT/'.git/healthmd-native-verification.lock',900):
        assert shutil.disk_usage(ROOT).free>=100*1024**3
        assert verify.snapshot(ROOT)==source
        assert run('node-version',[NODE,'--version']).stdout==b'v26.13.0\n'
        run('package-build',[NPM,'run','build'],PKG)
        p=run('pack',[NPM,'pack','--offline','--ignore-scripts','--json','--pack-destination',OUT],PKG)
        package=OUT/json.loads(p.stdout)[0]['filename']
        receipt['tarball_sha256']=sha(package)
        results=[]
        for name,variant in [('first','resume'),('second','resume'),('eof','abandon')]:
            prefix=OUT/name
            binary,proof=build(prefix,package,variant)
            refusal=probe(prefix,binary,proof,ARGV[:-1],False,False)
            result=probe(prefix,binary,proof,ARGV,variant=='resume',True,variant=='abandon')
            results.append({'case':name,'wrong_argv':refusal,'result':result})
            receipt['runtime']=results
            save()
        receipt['source_after']=verify.snapshot(ROOT)
        assert receipt['source_after']==source
    receipt['status']='passed'
except BaseException:
    receipt['status']='failed'
    raise
finally:
    save()
print(OUT/'receipt.json')
