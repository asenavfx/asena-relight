# blender -b --factory-startup --python test_addon.py -- <passdir> <outdir>
# Self-check: import passes, verify keep-look with no lights reproduces the source, then render lit.
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asena_relight as pg

passdir, outdir = map(os.path.abspath, sys.argv[sys.argv.index("--") + 1:][:2])
os.makedirs(outdir, exist_ok=True)
pg.register()

bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
plane = pg.build(bpy.context, pg.resolve_pass_dir(passdir))
sc = bpy.context.scene
sc.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items} else "BLENDER_EEVEE"
sc.render.resolution_percentage = 50
sc.frame_set(12)
print("fps", sc.render.fps, sc.render.fps_base, "frames", sc.frame_end, "res", sc.render.resolution_x, sc.render.resolution_y)


def render(name):
    sc.render.filepath = os.path.join(outdir, name)
    bpy.ops.render.render(write_still=True)
    return sc.render.filepath + ".png"


# 1) no lights, keep-look: must match source
plane.asena.depth_strength = 0.0
p = render("nolight_keeplook")
img = bpy.data.images.load(p)
out = np.array(img.pixels[:]).reshape(img.size[1], img.size[0], 4)
def load_px(pass_name):
    im = bpy.data.images.load(os.path.join(pg.resolve_pass_dir(passdir), pass_name, f"{pass_name}_00012.png"))
    im.scale(img.size[0], img.size[1])
    return np.array(im.pixels[:]).reshape(img.size[1], img.size[0], 4)


src, alpha = load_px("source"), load_px("alpha")[..., 0]  # alpha pass = footage alpha, auto matte or roto
vis = alpha > 0.99  # compare colour only where the footage is visible; alpha checked separately
err = float(np.abs(out[..., :3] - src[..., :3])[vis].mean())
aerr = float(np.abs(out[..., 3] - alpha).mean())
print(f"KEEP_LOOK_MEAN_ABS_ERROR {err:.4f} ALPHA_ERROR {aerr:.4f}")
assert err < 0.03, "keep-look without lights should reproduce the source"
assert aerr < 0.05, "alpha cut-out should match the footage alpha"

# 2) depth + a warm point light from the left, keep-look
plane.asena.depth_strength = 0.3
bpy.ops.asena.add_light(kind="POINT")
light = [o for o in sc.objects if o.type == "LIGHT"][0]
light.location = (-1.5, 0.5, 1.2)
light.data.color = (1.0, 0.55, 0.2)
light.data.energy = 60
render("lit_keeplook")

# 3) same light, PBR mode (Beeble-style)
plane.asena.keep_look = False
render("lit_pbr")
# 4) looks: each replaces the previous look's lights; a light the user added stays
plane.asena.keep_look = True
bpy.context.view_layer.objects.active = plane
user_light = light.name
for look in ("THREE_POINT", "RIM", "GOLDEN", "NEON", "MOON", "OVERHEAD"):
    assert bpy.ops.asena.apply_look(look=look) == {"FINISHED"}, look
    tagged = [o.name for o in sc.objects if o.get("asena_look")]
    assert all(sc.objects[n]["asena_look"] == look for n in tagged), (look, tagged)
    assert user_light in sc.objects, "a look removed the user's own light"
    if look in ("NEON", "OVERHEAD"):
        render(f"look_{look.lower()}")
print("LOOKS_OK", len([o for o in sc.objects if o.type == "LIGHT"]), "lights after the last look")

# 5) pass viewer: depth shows flat greyscale, Lit restores the shading
plane.asena.pass_view = "depth"
p = render("view_depth")
im = bpy.data.images.load(p)
px = np.array(im.pixels[:]).reshape(im.size[1], im.size[0], 4)
vis = px[..., 3] > 0.5
assert float(np.abs(px[..., 0] - px[..., 1])[vis].mean()) < 0.01, "depth view should be greyscale"
plane.asena.pass_view = "LIT"
assert plane.active_material.node_tree.nodes["PG_Alpha"].outputs[0].links, "Lit view not restored"

# 6) delete a light through the panel operator
assert bpy.ops.asena.light_op(name=user_light, op="DELETE") == {"FINISHED"}
assert user_light not in sc.objects
print("PASSGEN_BLENDER_OK")
