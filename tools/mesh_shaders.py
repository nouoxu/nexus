"""Prepare explicit 3D and presentation shaders without any nexus native module."""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import re
import shutil
import subprocess
from canvas_shaders import prepare, vulkan_shader_command

INCLUDE_RE = re.compile(rb'^\s*#\s*include\s+"([^"]+\.inc)"\s*$', re.MULTILINE)


def _mesh_stamp(source: Path, backend: str, items) -> str:
    h = hashlib.sha256()
    h.update(f'mesh-v1:{backend}\n'.encode('ascii'))
    for inc in sorted(source.glob('*.inc')):
        h.update(inc.name.encode('utf-8'))
        h.update(b'\0')
        h.update(inc.read_bytes())
    ext = '.msl' if backend == 'metal' else ('.hlsl' if backend == 'd3d12' else '')
    for shader, _, _ in items:
        p = source / f'{shader}{ext}'
        h.update(p.name.encode('utf-8'))
        h.update(b'\0')
        h.update(p.read_bytes())
    return h.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend', choices=('metal', 'vulkan', 'd3d12'))
    parser.add_argument('--out-dir', type=Path, default=Path('build/mesh-shaders'))
    args = parser.parse_args()
    backend = args.backend or {'Darwin': 'metal', 'Windows': 'd3d12'}.get(platform.system(), 'vulkan')
    prepare_mesh(backend, args.out_dir)


STAGE_PROFILES = {
    'vert': 'vs_6_0',
    'frag': 'ps_6_0',
    'comp': 'cs_6_0',
}


def discover_shaders(source: Path):
    items = []
    for msl_path in sorted(source.glob('*.msl')):
        stem = msl_path.stem
        if '.' not in stem:
            continue
        stage = stem.rsplit('.', 1)[1]
        if stage in STAGE_PROFILES:
            items.append((stem, stage, STAGE_PROFILES[stage]))
    return items


def expand_includes(raw: bytes, source: Path, stack: tuple[str, ...] = ()) -> bytes:
    if len(stack) > 8:
        raise RuntimeError(f'Recursive shader include depth exceeded: {" -> ".join(stack)}')

    def _replace(match: re.Match[bytes]) -> bytes:
        name = match.group(1).decode('utf-8')
        if name in stack:
            raise RuntimeError(f'Cyclic shader include detected: {" -> ".join(stack)} -> {name}')
        inc_path = source / name
        if not inc_path.is_file():
            raise FileNotFoundError(f'Missing shader include: {inc_path}')
        return expand_includes(inc_path.read_bytes(), source, stack + (name,))

    return INCLUDE_RE.sub(_replace, raw)


def prepare_mesh(backend, out_dir):
    prepare(backend, out_dir)
    source = Path(__file__).resolve().parents[1] / 'rendering/three_d/shaders'
    items = discover_shaders(source)
    stamp_path = out_dir / '.mesh_stamp.json'
    digest = _mesh_stamp(source, backend, items)
    if stamp_path.is_file():
        try:
            old = json.loads(stamp_path.read_text(encoding='utf-8'))
            if old.get('backend') == backend and old.get('sha256') == digest:
                if all((out_dir / f'{shader}.bin').is_file() for shader, _, _ in items):
                    print(f'Up-to-date {backend} cross-backend 3D shader artifacts in {out_dir}')
                    return
        except Exception:
            pass
    if backend == 'd3d12':
        compiler = shutil.which('dxc')
        if not compiler:
            raise SystemExit('d3d12 shaders require DXC')
    elif backend == 'vulkan':
        vulkan = vulkan_shader_command()
    for shader, stage, profile in items:
        output = out_dir / f'{shader}.bin'
        if backend == 'metal':
            data = expand_includes((source / f'{shader}.msl').read_bytes(), source)
            output.write_bytes(data)
        elif backend == 'd3d12':
            subprocess.run(
                [compiler, '-T', profile, '-E', 'main', '-I', str(source), '-Fo', str(output), str(source / f'{shader}.hlsl')],
                check=True,
            )
        else:
            subprocess.run([*vulkan, '-I' + str(source), '-o', str(output), str(source / shader)], check=True)
    stamp_path.write_text(json.dumps({'backend': backend, 'sha256': digest}) + '\n', encoding='utf-8')
    print(f'Prepared {backend} cross-backend 3D shader artifacts in {out_dir}')


if __name__ == '__main__':
    main()
