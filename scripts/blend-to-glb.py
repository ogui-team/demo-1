"""
blend-to-glb.py — headless .blend -> low-poly .glb (triangle budget + scale).

Run with the Blender-module venv (bpy), no system Blender:
  .venv-blend/Scripts/python.exe scripts/blend-to-glb.py -- <in.blend> <out.glb> \
      [--tris N] [--ratio R] [--height H]

--tris N   target TOTAL triangles (default 3000); per-mesh ratio = N / current.
--ratio R  explicit keep-fraction (overrides --tris).
--height H target world height in metres (Blender Z extent); 0 = no scaling.
"""
import sys
import bpy
from mathutils import Vector


def total_tris() -> int:
    n = 0
    for obj in bpy.data.objects:
        if obj.type != 'MESH' or obj.data is None:
            continue
        obj.data.calc_loop_triangles()
        n += len(obj.data.loop_triangles)
    return n


def scene_height() -> float:
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for obj in bpy.data.objects:
        if obj.type != 'MESH':
            continue
        for corner in obj.bound_box:
            w = obj.matrix_world @ Vector(corner)
            lo = Vector((min(lo.x, w.x), min(lo.y, w.y), min(lo.z, w.z)))
            hi = Vector((max(hi.x, w.x), max(hi.y, w.y), max(hi.z, w.z)))
    return hi.z - lo.z


def decimate_all(ratio: float) -> int:
    applied = 0
    for obj in list(bpy.data.objects):
        if obj.type != 'MESH':
            continue
        try:
            bpy.ops.object.select_all(action='DESELECT')
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            mod = obj.modifiers.new(name='cc0_decimate', type='DECIMATE')
            mod.ratio = ratio
            bpy.ops.object.modifier_apply(modifier=mod.name)
            applied += 1
        except Exception as exc:  # noqa: BLE001
            print(f'  skip {obj.name}: {exc}')
    return applied


def scale_all(factor: float) -> None:
    bpy.ops.object.select_all(action='SELECT')
    bpy.context.scene.cursor.location = (0.0, 0.0, 0.0)
    bpy.ops.transform.resize(value=(factor, factor, factor))
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)


def parse_args(argv):
    src, dst = argv[0], argv[1]
    tris, ratio, height = 3000.0, None, 0.0
    i = 2
    while i < len(argv):
        if argv[i] == '--tris':
            tris = float(argv[i + 1]); i += 2
        elif argv[i] == '--ratio':
            ratio = float(argv[i + 1]); i += 2
        elif argv[i] == '--height':
            height = float(argv[i + 1]); i += 2
        else:
            i += 1
    return src, dst, tris, ratio, height


def main() -> None:
    src, dst, tris, ratio, height = parse_args(sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.open_mainfile(filepath=src)
    before = total_tris()
    if ratio is None:
        ratio = max(0.02, min(1.0, tris / before)) if before > 0 else 1.0
    n = decimate_all(ratio)
    if height > 0:
        h = scene_height()
        if h > 1e-6:
            scale_all(height / h)
    bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', use_selection=False)
    print(f'OK {src} -> {dst} tris {before}->{int(before*ratio)} (ratio {ratio:.3f}, {n} meshes, h={height})')


if __name__ == '__main__':
    main()