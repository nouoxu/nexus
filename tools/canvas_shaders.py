"""Prepare canvas shaders without the nexus native bridge."""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import shutil
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend', choices=('metal', 'vulkan', 'd3d12'))
    parser.add_argument('--out-dir', type=Path, default=Path('build/canvas-shaders'))
    args = parser.parse_args()
    backend = args.backend or {'Darwin': 'metal', 'Windows': 'd3d12'}.get(platform.system(), 'vulkan')
    prepare(backend,args.out_dir)


def vulkan_shader_command():
    glslang = shutil.which('glslangValidator')
    if glslang:
        return [glslang, '-V']
    glslc = shutil.which('glslc')
    if glslc:
        return [glslc]
    raise SystemExit('vulkan shaders require glslangValidator or glslc')


def prepare(backend, out_dir):
    source = Path(__file__).resolve().parents[1] / 'rendering/two_d/shaders'
    out_dir.mkdir(parents=True, exist_ok=True)
    if backend == 'd3d12':
        compiler = shutil.which('dxc')
        if not compiler:
            raise SystemExit('d3d12 shaders require DXC')
    elif backend == 'vulkan':
        vulkan = vulkan_shader_command()
    targets = (
        ('canvas', 'vert', 'vs_6_0'),
        ('canvas', 'frag', 'ps_6_0'),
        ('ui_sdf', 'vert', 'vs_6_0'),
        ('ui_sdf', 'frag', 'ps_6_0'),
        ('ui_text', 'frag', 'ps_6_0'),
        ('lighting_2d', 'frag', 'ps_6_0'),
        ('bloom_2d', 'frag', 'ps_6_0'),
    )
    ext = '.msl' if backend == 'metal' else ('.hlsl' if backend == 'd3d12' else '')
    h = hashlib.sha256()
    h.update(f'canvas-v1:{backend}\n'.encode('ascii'))
    for name, stage, _ in targets:
        p = source / f'{name}.{stage}{ext}'
        h.update(p.name.encode('utf-8'))
        h.update(b'\0')
        h.update(p.read_bytes())
    digest = h.hexdigest()
    stamp_path = out_dir / '.canvas_stamp.json'
    if stamp_path.is_file() and (out_dir / 'format').is_file():
        try:
            old = json.loads(stamp_path.read_text(encoding='utf-8'))
            if old.get('backend') == backend and old.get('sha256') == digest:
                if all((out_dir / f'{name}.{stage}.bin').is_file() for name, stage, _ in targets):
                    print(f'Up-to-date {backend} shader artifacts in {out_dir}')
                    return
        except Exception:
            pass
    for name, stage, profile in targets:
        output = out_dir / f'{name}.{stage}.bin'
        if backend == 'metal':
            shutil.copyfile(source / f'{name}.{stage}.msl', output)
        elif backend == 'd3d12':
            subprocess.run([compiler, '-T', profile, '-E', 'main', '-Fo', str(output),
                            str(source / f'{name}.{stage}.hlsl')], check=True)
        else:
            subprocess.run([*vulkan, '-o', str(output), str(source / f'{name}.{stage}')], check=True)
    (out_dir / 'format').write_bytes(({'metal': 'msl', 'vulkan': 'spirv', 'd3d12': 'dxil'}[backend] + '\n').encode('ascii'))
    stamp_path.write_text(json.dumps({'backend': backend, 'sha256': digest}) + '\n', encoding='utf-8')
    print(f'Prepared {backend} shader artifacts in {out_dir}')


if __name__ == '__main__':
    main()
