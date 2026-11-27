"""Test-only bytecode packaging: retain exact production classes from reviewed owner sources."""
import argparse, hashlib, json, struct, zipfile
from pathlib import Path

def class_metadata(data):
    assert data[:4] == b'\xca\xfe\xba\xbe'
    at = 8
    def u2():
        nonlocal at
        n = struct.unpack_from('>H', data, at)[0]; at += 2; return n
    def u4():
        nonlocal at
        n = struct.unpack_from('>I', data, at)[0]; at += 4; return n
    count = u2(); pool = {}; classes = {}; methods = {}; index = 1
    while index < count:
        tag = data[at]; at += 1
        if tag == 1:
            n = u2(); pool[index] = data[at:at+n]; at += n
        elif tag in (3, 4): at += 4
        elif tag in (5, 6): at += 8; index += 1
        elif tag == 7: classes[index] = u2()
        elif tag == 12:
            methods[index] = u2()
            at += 2
        elif tag in (8, 16, 19, 20): at += 2
        elif tag in (9, 10, 11, 17, 18): at += 4
        elif tag == 15: at += 3
        else: raise ValueError('unknown class constant tag')
        index += 1
    at += 2
    class_name = pool[classes[u2()]]
    at += 2
    interfaces = [pool[classes[u2()]] for _ in range(u2())]
    for _ in range(2):
        for _ in range(u2()):
            at += 6
            for _ in range(u2()):
                u2(); size = u4(); at += size
    source = None
    enclosing_method = None
    for _ in range(u2()):
        key = u2(); size = u4()
        if pool[key] == b'SourceFile':
            assert source is None and size == 2
            source = pool[struct.unpack_from('>H', data, at)[0]].decode('utf-8')
        if pool[key] == b'EnclosingMethod':
            assert enclosing_method is None and size == 4
            class_index, method_index = struct.unpack_from('>HH', data, at)
            if method_index:
                enclosing_method = (pool[classes[class_index]], pool[methods[method_index]])
        at += size
    assert at == len(data)
    return source, enclosing_method, class_name, interfaces

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root', type=Path, required=True)
    p.add_argument('--owners', type=Path, required=True)
    p.add_argument('--input', type=Path)
    p.add_argument('--output', type=Path)
    p.add_argument('--check-sources', action='store_true', help='verify reviewed source digests without building the APK')
    a = p.parse_args()
    if a.check_sources:
        if a.input is not None or a.output is not None:
            p.error('--check-sources takes neither --input nor --output')
    elif a.input is None or a.output is None:
        p.error('--input and --output are required when packaging bytecode')
    policy = json.loads(a.owners.read_bytes()); owners = policy['owners']
    for row in owners:
        path = a.root / row['path']
        if hashlib.sha256(path.read_bytes()).hexdigest() != row['sha256']:
            raise SystemExit(f"Android planner owner source digest mismatch: {row['path']}")
    if a.check_sources:
        return
    mapping = {(row['package'].replace('.', '/') + '/', Path(row['path']).name): row['path'] for row in owners}
    selected = {}; found = set()
    with zipfile.ZipFile(a.input) as z:
        for name in sorted(z.namelist()):
            if name.endswith('.class'):
                if Path(name).name == 'R.class' or Path(name).name.startswith('R$'): continue
                data = z.read(name); source, _, _, _ = class_metadata(data)
                key = (name.rsplit('/', 1)[0] + '/', source)
                if name == 'com/healthmd/BuildConfig.class': owner = 'actual-generated-BuildConfig'
                elif key in mapping: owner = mapping[key]; found.add(owner)
                else: continue
                selected[name] = (data, owner)
            elif name.startswith('META-INF/') and name.endswith('.kotlin_module'):
                selected[name] = (z.read(name), 'unchanged-kotlin-module-metadata')
        # Inlined helpers can name the Kotlin standard library as SourceFile.
        # Bind every reviewed entry to its app method, source and interface.
        helpers = [
            (name, enclosing, 'Comparisons.kt', 'java/util/Comparator')
            for name, enclosing in policy['inline_comparators'].items()
        ]
        helpers.extend(
            (name, enclosing, enclosing['source'], enclosing['interface'])
            for name, enclosing in policy.get('inline_helpers', {}).items()
        )
        for name, enclosing, expected_source, expected_interface in helpers:
            owner_class = enclosing['class']
            method = enclosing['method']
            assert name not in selected and name.startswith(owner_class + '$'), name
            owner = selected[owner_class + '.class'][1]
            assert owner in found, name
            data = z.read(name)
            source, actual_method, actual_name, interfaces = class_metadata(data)
            assert source == expected_source and actual_name + b'.class' == name.encode(), name
            assert actual_method == (owner_class.encode(), method.encode()), name
            assert interfaces == [expected_interface.encode()], name
            selected[name] = (data, owner)
    assert found == {row['path'] for row in owners}, 'missing reviewed owner classes'
    assert 'com/healthmd/domain/exportengine/NativeTypeScriptDailyShadowPlanner.class' in selected
    assert 'com/healthmd/domain/exportengine/NativeTypeScriptDailyShadowPlannerKt.class' in selected
    assert all(not any(word in n for word in ['HealthMdApplication', 'HealthConnect', 'CredentialStore', 'Clinic']) for n in selected)
    a.output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(a.output, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, (data, _) in sorted(selected.items()):
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0)); info.external_attr = 0o100644 << 16
            z.writestr(info, data)
    with zipfile.ZipFile(a.output) as z:
        assert all(z.read(name) == data for name, (data, _) in selected.items())
    a.output.with_suffix('.provenance.json').write_text(json.dumps({
        'input_sha256': hashlib.sha256(a.input.read_bytes()).hexdigest(),
        'output_sha256': hashlib.sha256(a.output.read_bytes()).hexdigest(),
        'owners_sha256': hashlib.sha256(a.owners.read_bytes()).hexdigest(),
        'inline_comparators': policy['inline_comparators'],
        'inline_helpers': policy.get('inline_helpers', {}),
        'classes': {n: {'sha256': hashlib.sha256(data).hexdigest(), 'owner': owner} for n, (data, owner) in sorted(selected.items())},
        'class_bytes_modified': False,
    }, indent=2) + '\n')
if __name__ == '__main__': main()
