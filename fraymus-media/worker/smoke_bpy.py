import bpy, sys
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=1)
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, location=(1.5, 0, 0))
bpy.ops.export_scene.gltf(filepath="/jobs/smoke.glb", export_format="GLB")
try:
    bpy.ops.wm.obj_export(filepath="/jobs/smoke.obj")
except AttributeError:
    bpy.ops.export_scene.obj(filepath="/jobs/smoke.obj")
print("BPY_OK", bpy.app.version_string)
