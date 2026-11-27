"""Asena Relight: import a pass set (zip or folder) as a relightable, depth-displaced plane."""

bl_info = {
    "name": "Asena Relight",
    "author": "Asena",
    "version": (0, 2, 0),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar (N) > Asena",
    "doc_url": "https://asenatools.com",
    "description": "Generate or import PBR/depth/alpha passes and relight footage on a fitted plane",
    "category": "Import-Export",
}

import json
import os
import subprocess
import threading
import zipfile

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, IntProperty, StringProperty
from bpy_extras.io_utils import ImportHelper

GRID_BASE = 32  # base rows; Subdivision (simple) multiplies by 2^level


# ---------------------------------------------------------------- loading

def resolve_pass_dir(path):
    """Accept a .zip, a folder, or manifest.json. Returns the folder holding manifest.json."""
    path = os.path.abspath(bpy.path.abspath(path))
    if path.lower().endswith(".zip"):
        out = os.path.splitext(path)[0] + "_passes"
        if not os.path.isfile(os.path.join(out, "manifest.json")):
            with zipfile.ZipFile(path) as z:
                for m in z.namelist():  # refuse path traversal in untrusted zips
                    if os.path.isabs(m) or ".." in m.replace("\\", "/").split("/"):
                        raise ValueError(f"Unsafe path in zip: {m}")
                z.extractall(out)
        path = out
    if os.path.isfile(path):
        path = os.path.dirname(path)
    if not os.path.isfile(os.path.join(path, "manifest.json")):
        raise FileNotFoundError("No manifest.json found (expected an Asena Relight pass zip or folder)")
    return path


def load_seq(folder, pattern, frames, non_color):
    first = os.path.realpath(os.path.join(folder, pattern.replace("%05d", "00001")))
    root = os.path.realpath(folder)
    if first == root or os.path.commonpath([root, first]) != root:  # manifest paths must stay inside the pass folder
        raise ValueError(f"Unsafe pass path in manifest: {pattern}")
    img = bpy.data.images.load(first, check_existing=True)
    if frames > 1:
        img.source = "SEQUENCE"
    img.colorspace_settings.name = "Non-Color" if non_color else "sRGB"
    img.alpha_mode = "STRAIGHT"
    return img


def setup_user(iu, frames):
    iu.frame_duration = frames
    iu.frame_start = 1
    iu.frame_offset = 0
    iu.use_auto_refresh = True
    iu.use_cyclic = False


# ---------------------------------------------------------------- scene build

def build(context, folder):
    with open(os.path.join(folder, "manifest.json"), encoding="utf-8") as f:
        man = json.load(f)
    w, h, frames = man["width"], man["height"], man["frames"]
    name = os.path.splitext(man.get("source", "shot"))[0][:40] or "shot"
    scene = context.scene

    # render settings match the footage exactly
    scene.render.resolution_x, scene.render.resolution_y = w, h
    scene.render.resolution_percentage = 100
    num, den = (man.get("fps_rational") or f"{man['fps']}/1").split("/")
    scene.render.fps, scene.render.fps_base = int(num), float(den) or 1.0  # 24000/1001 stays exact
    scene.frame_start, scene.frame_end = 1, frames
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"  # so emission(source) reproduces the footage 1:1

    imgs = {k: load_seq(folder, p, frames, k not in ("source", "basecolor"))
            for k, p in man["passes"].items()}

    # plane: height 2, width = 2 * aspect, facing +Z
    aspect = w / h
    rows = GRID_BASE
    cols = max(1, round(rows * aspect))
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=cols, y_subdivisions=rows, size=2,
                                    location=(0, 0, 0), enter_editmode=False)
    plane = context.active_object
    plane.name = f"PG_{name}"
    plane.scale = (aspect, 1, 1)
    bpy.ops.object.transform_apply(scale=True)

    sub = plane.modifiers.new("PG_Resolution", "SUBSURF")
    sub.subdivision_type = "SIMPLE"
    sub.levels = sub.render_levels = 3

    tex = bpy.data.textures.new(f"PG_{name}_depth", type="IMAGE")
    tex.image = imgs["depth"]
    tex.extension = "EXTEND"
    setup_user(tex.image_user, frames)
    disp = plane.modifiers.new("PG_Depth", "DISPLACE")
    disp.texture = tex
    disp.texture_coords = "UV"
    disp.direction = "Z"
    disp.mid_level = 0.0
    disp.strength = 0.3

    plane.data.materials.append(build_material(name, imgs, frames))
    for poly in plane.data.polygons:
        poly.use_smooth = True

    # camera: orthographic, exactly framing the plane, so extrusion never changes the 2D framing
    cam_data = bpy.data.cameras.new(f"PG_{name}_cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 2 * max(aspect, 1)
    cam_data.sensor_fit = "AUTO"
    cam_data.clip_end = 100
    cam = bpy.data.objects.new(f"PG_{name}_cam", cam_data)
    cam.location = (0, 0, 10)
    context.collection.objects.link(cam)
    scene.camera = cam

    world = scene.world or bpy.data.worlds.new("World")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[1].default_value = 0.0  # no ambient: only your lights change the look

    s = plane.asena
    s.is_passgen = True
    s.folder = folder
    s.aspect = aspect
    context.view_layer.objects.active = plane
    plane.select_set(True)
    return plane


def tex_node(nt, img, frames, loc, label):
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = img
    n.label = label
    n.name = f"PG_{label}"
    n.location = loc
    n.interpolation = "Linear"
    n.extension = "EXTEND"
    setup_user(n.image_user, frames)
    return n


def build_material(name, imgs, frames):
    mat = bpy.data.materials.new(f"PG_{name}")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    L = nt.links.new

    out = nt.nodes.new("ShaderNodeOutputMaterial"); out.location = (1300, 0)
    t = {k: tex_node(nt, imgs[k], frames, (-700, 400 - i * 280), k)
         for i, k in enumerate(["source", "basecolor", "normal", "roughness", "specular", "metallic", "alpha", "depth"])}
    # depth shapes the plane (Displace modifier); its node here only feeds the pass viewer

    # PBR branch (Beeble-style): basecolor lit by your lights
    pbr = nt.nodes.new("ShaderNodeBsdfPrincipled"); pbr.name = "PG_PBR"; pbr.location = (200, 300)
    nmap = nt.nodes.new("ShaderNodeNormalMap"); nmap.name = "PG_NormalMap"; nmap.location = (-200, -100)
    nmap.space = "OBJECT"  # pass is camera-space; plane object space == camera space
    L(t["normal"].outputs["Color"], nmap.inputs["Color"])
    L(t["basecolor"].outputs["Color"], pbr.inputs["Base Color"])
    L(t["roughness"].outputs["Color"], pbr.inputs["Roughness"])
    L(t["metallic"].outputs["Color"], pbr.inputs["Metallic"])
    spec_in = pbr.inputs.get("Specular IOR Level") or pbr.inputs.get("Specular")
    L(t["specular"].outputs["Color"], spec_in)
    L(nmap.outputs["Normal"], pbr.inputs["Normal"])

    # Keep-look branch: source emitted 1:1, plus source-coloured response to your lights
    look_bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled"); look_bsdf.name = "PG_LookBSDF"; look_bsdf.location = (200, -300)
    L(t["source"].outputs["Color"], look_bsdf.inputs["Base Color"])
    L(t["roughness"].outputs["Color"], look_bsdf.inputs["Roughness"])
    L(t["specular"].outputs["Color"], look_bsdf.inputs.get("Specular IOR Level") or look_bsdf.inputs.get("Specular"))
    L(nmap.outputs["Normal"], look_bsdf.inputs["Normal"])
    emit = nt.nodes.new("ShaderNodeEmission"); emit.name = "PG_Original"; emit.location = (200, -650)
    L(t["source"].outputs["Color"], emit.inputs["Color"])
    emit.inputs["Strength"].default_value = 1.0
    add = nt.nodes.new("ShaderNodeAddShader"); add.location = (550, -400)
    L(emit.outputs[0], add.inputs[0]); L(look_bsdf.outputs[0], add.inputs[1])

    mode = nt.nodes.new("ShaderNodeMixShader"); mode.name = "PG_Mode"; mode.location = (800, 0)
    mode.inputs[0].default_value = 1.0  # 1 = keep original look
    L(pbr.outputs[0], mode.inputs[1]); L(add.outputs[0], mode.inputs[2])

    # alpha cut-out
    transp = nt.nodes.new("ShaderNodeBsdfTransparent"); transp.location = (800, -300)
    cut = nt.nodes.new("ShaderNodeMixShader"); cut.name = "PG_Alpha"; cut.location = (1050, 0)
    L(t["alpha"].outputs["Color"], cut.inputs[0])
    L(transp.outputs[0], cut.inputs[1]); L(mode.outputs[0], cut.inputs[2])
    L(cut.outputs[0], out.inputs["Surface"])

    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "DITHERED"
    elif hasattr(mat, "blend_method"):
        mat.blend_method = "HASHED"
    return mat


# ---------------------------------------------------------------- live settings

PASS_VIEWS = [("LIT", "Lit", "The relit result"), ("source", "Source", ""), ("basecolor", "Base Color", ""),
              ("normal", "Normal", ""), ("depth", "Depth", ""), ("roughness", "Roughness", ""),
              ("specular", "Specular", ""), ("metallic", "Metallic", ""), ("alpha", "Alpha Matte", "")]


def set_pass_view(mat, view):
    """Show one pass flat on the plane (emission), or the lit result."""
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    out = next((n for n in nodes if n.type == "OUTPUT_MATERIAL"), None)
    if not out:
        return
    for l in list(out.inputs["Surface"].links):
        links.remove(l)
    if view == "LIT" or f"PG_{view}" not in nodes:
        if "PG_Alpha" in nodes:
            links.new(nodes["PG_Alpha"].outputs[0], out.inputs["Surface"])
        return
    emit = nodes.get("PG_View") or nodes.new("ShaderNodeEmission")
    emit.name = "PG_View"
    emit.location = (1050, -350)
    for l in list(emit.inputs["Color"].links):
        links.remove(l)
    links.new(nodes[f"PG_{view}"].outputs["Color"], emit.inputs["Color"])
    links.new(emit.outputs[0], out.inputs["Surface"])


def update_settings(self, context):
    ob = self.id_data
    mat = ob.active_material
    nodes = mat.node_tree.nodes if mat and mat.node_tree else {}
    if "PG_Depth" in ob.modifiers:
        ob.modifiers["PG_Depth"].strength = self.depth_strength if self.use_depth else 0.0
    if "PG_Resolution" in ob.modifiers:
        sub = ob.modifiers["PG_Resolution"]
        sub.levels = sub.render_levels = self.resolution
    if "PG_Mode" in nodes:
        nodes["PG_Mode"].inputs[0].default_value = 1.0 if self.keep_look else 0.0
    if "PG_Original" in nodes:
        nodes["PG_Original"].inputs["Strength"].default_value = self.original_strength
    if "PG_NormalMap" in nodes:
        nodes["PG_NormalMap"].inputs["Strength"].default_value = self.normal_strength
    if "PG_Alpha" in nodes and "PG_alpha" in nodes:
        links = mat.node_tree.links
        fac = nodes["PG_Alpha"].inputs[0]
        for l in list(fac.links):
            links.remove(l)
        if self.use_alpha:
            links.new(nodes["PG_alpha"].outputs["Color"], fac)
        else:
            fac.default_value = 1.0
    if mat and mat.node_tree:
        set_pass_view(mat, self.pass_view)
    cam = context.scene.camera
    if cam and cam.name.startswith("PG_") and cam.data.type in ("ORTHO", "PERSP"):
        cam.data.type = self.camera_type
        if self.camera_type == "PERSP":
            # distance so the z=0 plane exactly fills frame: d = half_width / tan(fov/2)
            import math
            half = max(self.aspect, 1)
            cam.data.sensor_fit = "AUTO"
            fov = cam.data.angle
            cam.location.z = half / math.tan(fov / 2)
        else:
            cam.location.z = 10


class AsenaSettings(bpy.types.PropertyGroup):
    is_passgen: BoolProperty(default=False)
    folder: StringProperty(subtype="DIR_PATH")
    aspect: FloatProperty(default=1.0)
    depth_strength: FloatProperty(name="Depth Strength", default=0.3, min=0, soft_max=2, update=update_settings,
                                  description="How far the depth pass pushes the plane toward the camera")
    use_depth: BoolProperty(name="Depth", default=True, update=update_settings, description="Displace the plane by the depth pass")
    resolution: IntProperty(name="Mesh Detail", default=3, min=0, max=6, update=update_settings,
                            description="Subdivision level: rows = 32 x 2^level. Higher follows the depth more closely")
    keep_look: BoolProperty(name="Keep Original Look", default=True, update=update_settings,
                            description="On: the footage stays as it is and lights add on top (best for anime). Off: full relight from the base colour pass")
    original_strength: FloatProperty(name="Original", default=1.0, min=0, soft_max=2, update=update_settings,
                                     description="Brightness of the untouched footage under your lights")
    normal_strength: FloatProperty(name="Surface Detail", default=1.0, min=0, soft_max=2, update=update_settings,
                                   description="Strength of the normal pass: how much the lights follow the surface shape")
    use_alpha: BoolProperty(name="Matte", default=True, update=update_settings, description="Cut the subject out with the alpha pass")
    camera_type: EnumProperty(name="Camera", items=[("ORTHO", "Locked", "Orthographic: the framing never shifts"),
                                                     ("PERSP", "Perspective", "Real parallax when you orbit")],
                              default="ORTHO", update=update_settings)
    pass_view: EnumProperty(name="View", items=PASS_VIEWS, default="LIT", update=update_settings,
                            description="Show the relit result or one pass on the plane")


# ---------------------------------------------------------------- looks (same six as the app and the AE panel)

def _l(kind, name, **o):
    d = dict(kind=kind, name=name, x=0.22, y=0.78, z=0.6, tx=0.5, ty=0.5, az=-35.0, el=30.0, color="#ffffff",
             kelvin=5200.0, intensity=1.2 if kind == "SUN" else 2.0, cone=28.0, softness=0.35)
    d.update(o)
    return d


LOOKS = {
    "THREE_POINT": ("Three-Point", dict(original=0.65), [
        _l("POINT", "Key", x=0.18, y=0.78, z=0.7, kelvin=4300, intensity=2.4),
        _l("POINT", "Fill", x=0.86, y=0.55, z=0.6, kelvin=8000, intensity=0.9),
        _l("SPOT", "Rim", x=0.55, y=0.95, z=-0.35, tx=0.5, ty=0.55, kelvin=6500, intensity=3.5, cone=45)]),
    "RIM": ("Rim Only", dict(original=0.55), [
        _l("POINT", "Rim Left", x=0.05, y=0.6, z=-0.4, kelvin=9000, intensity=4),
        _l("POINT", "Rim Right", x=0.95, y=0.6, z=-0.4, kelvin=3800, intensity=4)]),
    "GOLDEN": ("Golden Hour", dict(original=0.5, ambient=0.12, ambient_color="#6f86c8"), [
        _l("SUN", "Sun", az=-62, el=12, kelvin=2900, intensity=1.6)]),
    "NEON": ("Neon Night", dict(original=0.4, exposure=-0.1), [
        _l("POINT", "Magenta", x=0.08, y=0.55, z=0.35, color="#ff4fc8", kelvin=6500, intensity=4),
        _l("POINT", "Cyan", x=0.92, y=0.45, z=0.35, color="#3fe3ff", kelvin=6500, intensity=4)]),
    "MOON": ("Moonlight", dict(original=0.6, exposure=-0.5, ambient=0.1, ambient_color="#5872b8"), [
        _l("SUN", "Moon", az=30, el=42, kelvin=9500, intensity=1.1)]),
    "OVERHEAD": ("Overhead", dict(original=0.55), [
        _l("SPOT", "Top", x=0.5, y=1.1, z=0.4, tx=0.5, ty=0.45, kelvin=5600, intensity=4, cone=34, softness=0.5)]),
}
LOOK_ICONS = {"THREE_POINT": "LIGHT", "RIM": "LIGHT_POINT", "GOLDEN": "LIGHT_SUN", "NEON": "COLORSET_06_VEC",
              "MOON": "OUTLINER_OB_LIGHT", "OVERHEAD": "LIGHT_SPOT"}


def hex_rgb(h):
    n = int(h.lstrip("#"), 16)
    return ((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255)


def kelvin_rgb(k):
    """Same Kelvin fit as the app, normalised so 6500 K is white."""
    import math

    def fit(k):
        t = k / 100
        if t <= 66:
            r, g = 255, 99.47 * math.log(t) - 161.12
            b = 0 if t <= 19 else 138.52 * math.log(t - 10) - 305.04
        else:
            r, g, b = 329.7 * (t - 60) ** -0.1332, 288.12 * (t - 60) ** -0.0755, 255
        return [min(255, max(0, v)) / 255 for v in (r, g, b)]
    c, w = fit(k), fit(6500)
    return tuple(c[i] / w[i] for i in range(3))


def plane_point(plane, x, y, z):
    """App light coordinates (x, y in 0..1 of the frame, z in frame heights toward the camera) -> world."""
    a = plane.asena.aspect
    return ((x - 0.5) * 2 * a, (y - 0.5) * 2, z * 2)


def remove_look_lights(context):
    # by name: removing a light also removes its aim empty, so object references would go stale mid-loop
    for name in [o.name for o in context.scene.objects if o.get("asena_look")]:
        ob = bpy.data.objects.get(name)
        if not ob:
            continue
        data = ob.data if ob.type == "LIGHT" else None
        bpy.data.objects.remove(ob, do_unlink=True)
        if data and data.users == 0:
            bpy.data.lights.remove(data)


def make_light(context, plane, d, tag):
    from mathutils import Vector
    import math
    kind = d["kind"]
    data = bpy.data.lights.new(f"PG_{d['name']}", kind)
    k, c = kelvin_rgb(d["kelvin"]), hex_rgb(d["color"])
    rgb = [c[i] * k[i] for i in range(3)]
    m = max(rgb) or 1.0
    data.color = [v / m for v in rgb]
    power = d["intensity"] * m  # approximate match to the app's brightness
    data.energy = {"POINT": power * 50, "SPOT": power * 80, "AREA": power * 60, "SUN": power * 1.5}[kind]
    if kind == "SPOT":
        data.spot_size = math.radians(min(170, d["cone"] * 2))
        data.spot_blend = d["softness"]
    ob = bpy.data.objects.new(d["name"], data)
    context.collection.objects.link(ob)
    ob["asena_look"] = tag
    if kind == "SUN":
        az, el = math.radians(d["az"]), math.radians(d["el"])
        to_light = Vector((math.sin(az) * math.cos(el), math.sin(el), math.cos(az) * math.cos(el)))
        ob.location = to_light * 4
        ob.rotation_euler = to_light.to_track_quat("Z", "Y").to_euler()  # sun shines along its -Z
        return ob
    x, y, z = plane_point(plane, d["x"], d["y"], d["z"])
    ob.location = (x, y, max(z, 0.15))  # a light behind the footage plane can't reach it: keep it grazing
    tgt = bpy.data.objects.new(f"{d['name']} Aim", None)
    tgt.empty_display_size = 0.15
    tgt.location = plane_point(plane, d["tx"], d["ty"], 0) if kind in ("SPOT", "AREA") else plane.location
    context.collection.objects.link(tgt)
    tgt["asena_look"] = tag
    ob["asena_target"] = tgt.name
    con = ob.constraints.new("TRACK_TO")
    con.target = tgt
    con.track_axis, con.up_axis = "TRACK_NEGATIVE_Z", "UP_Y"
    return ob


def find_plane(context):
    ob = context.active_object
    if ob and ob.asena.is_passgen:
        return ob
    return next((o for o in context.scene.objects if o.asena.is_passgen), None)


# ---------------------------------------------------------------- engine (the installed Asena Relight app)

def find_engine(context):
    """(command list prefix, env) to run passgen, or (None, reason)."""
    prefs = context.preferences.addons[__package__].preferences
    p = bpy.path.abspath(prefs.passgen_path) if prefs.passgen_path else ""
    if p and os.path.exists(p):
        return (["node", p] if p.lower().endswith(".js") else [p]), None
    local = os.environ.get("LOCALAPPDATA", "")
    for app_dir in (os.path.join(local, "Programs", "Asena Relight"), os.path.join(local, "Programs", "asena-relight")):
        exe, js = os.path.join(app_dir, "Asena Relight.exe"), os.path.join(app_dir, "resources", "engine", "passgen.js")
        if os.path.exists(exe) and os.path.exists(js):
            return [exe, js], {"ELECTRON_RUN_AS_NODE": "1"}  # the app's own runtime, no Node install needed
    return None, "Install the Asena Relight app (asenatools.com), or set the engine path in the add-on preferences"


# ---------------------------------------------------------------- operators

class PG_OT_import(bpy.types.Operator, ImportHelper):
    """Import an Asena Relight pass zip or folder as a relightable plane with a fitted camera"""
    bl_idname = "asena.import_passes"
    bl_label = "Import Passes"
    filter_glob: StringProperty(default="*.zip;manifest.json", options={"HIDDEN"})

    def execute(self, context):
        try:
            build(context, resolve_pass_dir(self.filepath))
        except Exception as e:  # surface to the user, never half-crash silently
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        return {"FINISHED"}


class PG_OT_generate(bpy.types.Operator, ImportHelper):
    """Generate passes from a video with the Asena Relight engine, then import them"""
    bl_idname = "asena.generate"
    bl_label = "Generate From Video"
    filter_glob: StringProperty(default="*.mp4;*.mov;*.avi;*.mkv;*.webm;*.png", options={"HIDDEN"})
    _timer = None

    def execute(self, context):
        cmd, env = find_engine(context)
        if not cmd:
            self.report({"ERROR"}, env)
            return {"CANCELLED"}
        self.out = os.path.splitext(self.filepath)[0] + "_passes"
        cmd = cmd + ["generate", self.filepath, "-o", self.out]
        run_env = dict(os.environ, **(env or {}))
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=run_env,
                                     creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.last = {}
        threading.Thread(target=self._read, daemon=True).start()
        self._timer = context.window_manager.event_timer_add(0.5, window=context.window)
        context.window_manager.modal_handler_add(self)
        return {"RUNNING_MODAL"}

    def _read(self):
        for line in self.proc.stdout:
            try:
                self.last = json.loads(line)
            except ValueError:
                pass

    def modal(self, context, event):
        if event.type == "ESC":
            self.proc.kill()
            self._finish(context)
            self.report({"WARNING"}, "Asena cancelled")
            return {"CANCELLED"}
        if event.type != "TIMER":
            return {"PASS_THROUGH"}
        m = self.last
        if m.get("stage") == "frame":
            context.workspace.status_text_set(f"Asena: frame {m['frame']}/{m['of']} ({m['fps']} fps)  Esc to cancel")
        if self.proc.poll() is None:
            return {"PASS_THROUGH"}
        self._finish(context)
        if m.get("stage") == "error" or self.proc.returncode:
            self.report({"ERROR"}, f"Asena failed: {m.get('message', 'see console')}")
            return {"CANCELLED"}
        build(context, self.out)
        return {"FINISHED"}

    def _finish(self, context):
        context.window_manager.event_timer_remove(self._timer)
        context.workspace.status_text_set(None)


class PG_OT_apply_look(bpy.types.Operator):
    """Light the shot with this look. Replaces the previous look's lights; lights you added yourself stay"""
    bl_idname = "asena.apply_look"
    bl_label = "Apply Look"
    bl_options = {"REGISTER", "UNDO"}
    look: EnumProperty(items=[(k, v[0], "") for k, v in LOOKS.items()])

    def execute(self, context):
        plane = find_plane(context)
        if not plane:
            self.report({"ERROR"}, "Import passes first")
            return {"CANCELLED"}
        name, g, lights = LOOKS[self.look]
        remove_look_lights(context)
        for d in lights:
            make_light(context, plane, d, self.look)
        s = plane.asena
        s.keep_look = True
        s.original_strength = g.get("original", 1.0)
        sc = context.scene
        sc.view_settings.exposure = g.get("exposure", 0.0)
        world = sc.world
        if world and world.use_nodes and world.node_tree.nodes.get("Background"):
            bg = world.node_tree.nodes["Background"]
            bg.inputs[0].default_value = (*hex_rgb(g.get("ambient_color", "#ffffff")), 1)
            bg.inputs[1].default_value = g.get("ambient", 0.0) * 2
        context.view_layer.objects.active = plane
        self.report({"INFO"}, f"Applied {name}")
        return {"FINISHED"}


class PG_OT_add_light(bpy.types.Operator):
    """Add a light aimed at the footage"""
    bl_idname = "asena.add_light"
    bl_label = "Add Light"
    bl_options = {"REGISTER", "UNDO"}
    kind: EnumProperty(items=[("POINT", "Point", ""), ("SUN", "Sun", ""), ("SPOT", "Spot", ""), ("AREA", "Area", "")])

    def execute(self, context):
        plane = find_plane(context)
        if not plane:
            self.report({"ERROR"}, "Import passes first")
            return {"CANCELLED"}
        n = sum(1 for o in context.scene.objects if o.type == "LIGHT")
        spots = [(0.25, 0.72), (0.75, 0.68), (0.5, 0.92), (0.5, 0.3)]
        x, y = spots[n % len(spots)]
        ob = make_light(context, plane, _l(self.kind, f"{self.kind.title()} {n + 1}", x=x, y=y), "")
        del ob["asena_look"]  # yours: a look never removes it
        for o in context.selected_objects:
            o.select_set(False)
        ob.select_set(True)
        context.view_layer.objects.active = ob
        return {"FINISHED"}


class PG_OT_light_op(bpy.types.Operator):
    """Select or delete a light"""
    bl_idname = "asena.light_op"
    bl_label = "Light"
    bl_options = {"REGISTER", "UNDO"}
    name: StringProperty()
    op: EnumProperty(items=[("SELECT", "Select", ""), ("DELETE", "Delete", "")])

    def execute(self, context):
        ob = bpy.data.objects.get(self.name)
        if not ob:
            return {"CANCELLED"}
        if self.op == "SELECT":
            for o in context.selected_objects:
                o.select_set(False)
            ob.select_set(True)
            context.view_layer.objects.active = ob
        else:
            tgt = ob.get("asena_target")
            if tgt and tgt in bpy.data.objects:
                bpy.data.objects.remove(bpy.data.objects[tgt], do_unlink=True)
            bpy.data.objects.remove(ob, do_unlink=True)
        return {"FINISHED"}


class PG_OT_render(bpy.types.Operator):
    """Render the relit shot"""
    bl_idname = "asena.render"
    bl_label = "Render"
    animation: BoolProperty(default=False)

    def execute(self, context):
        bpy.ops.render.render("INVOKE_DEFAULT", animation=self.animation)
        return {"FINISHED"}


# ---------------------------------------------------------------- UI

class PG_PT_panel(bpy.types.Panel):
    bl_label = "Asena Relight"
    bl_idname = "PG_PT_panel"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Asena"

    def draw_header(self, context):
        self.layout.label(text="", icon="LIGHT")

    def draw(self, context):
        lay = self.layout
        plane = find_plane(context)
        col = lay.column(align=True)
        col.scale_y = 1.3
        col.operator("asena.generate", icon="RENDER_ANIMATION")
        col.operator("asena.import_passes", icon="IMPORT")
        if not plane:
            box = lay.box()
            box.label(text="Generate passes from a video, or", icon="INFO")
            box.label(text="import a pass zip / folder from the app.")
            cmd, why = find_engine(context)
            if not cmd:
                box.label(text="Engine: not found", icon="ERROR")
            return
        row = lay.row()
        row.label(text=os.path.basename(os.path.normpath(plane.asena.folder)) or plane.name, icon="FILE_MOVIE")
        row.prop(plane.asena, "pass_view", text="")


class _Sub:
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Asena"
    bl_parent_id = "PG_PT_panel"

    @classmethod
    def poll(cls, context):
        return find_plane(context) is not None


class PG_PT_looks(_Sub, bpy.types.Panel):
    bl_label = "Looks"

    def draw(self, context):
        grid = self.layout.grid_flow(columns=2, even_columns=True, align=True)
        for k, (name, _, _) in LOOKS.items():
            grid.operator("asena.apply_look", text=name, icon=LOOK_ICONS[k]).look = k


class PG_PT_lights(_Sub, bpy.types.Panel):
    bl_label = "Lights"

    def draw(self, context):
        lay = self.layout
        row = lay.row(align=True)
        for k, ic in (("POINT", "LIGHT_POINT"), ("SPOT", "LIGHT_SPOT"), ("SUN", "LIGHT_SUN"), ("AREA", "LIGHT_AREA")):
            row.operator("asena.add_light", text=k.title(), icon=ic).kind = k
        lights = [o for o in context.scene.objects if o.type == "LIGHT"]
        if not lights:
            lay.label(text="No lights yet: add one or pick a look", icon="INFO")
        active = context.active_object
        for ob in lights:
            box = lay.box()
            r = box.row(align=True)
            ic = {"POINT": "LIGHT_POINT", "SPOT": "LIGHT_SPOT", "SUN": "LIGHT_SUN", "AREA": "LIGHT_AREA"}.get(ob.data.type, "LIGHT")
            sel = r.operator("asena.light_op", text=ob.name, icon=ic, emboss=ob == active, depress=ob == active)
            sel.name, sel.op = ob.name, "SELECT"
            r.prop(ob, "hide_viewport", text="", emboss=False)
            r.prop(ob, "hide_render", text="", emboss=False)
            d = r.operator("asena.light_op", text="", icon="X", emboss=False)
            d.name, d.op = ob.name, "DELETE"
            r = box.row(align=True)
            r.prop(ob.data, "color", text="")
            r.prop(ob.data, "energy", text="Power")
            if ob == active:
                c = box.column(align=True)
                if ob.data.type == "SPOT":
                    c.prop(ob.data, "spot_size", text="Cone")
                    c.prop(ob.data, "spot_blend", text="Softness")
                if ob.data.type in ("POINT", "SPOT"):
                    c.prop(ob.data, "shadow_soft_size", text="Size")
                if ob.data.type == "AREA":
                    c.prop(ob.data, "size", text="Size")
                if ob.data.type == "SUN":
                    c.prop(ob.data, "angle", text="Softness")
                if hasattr(ob.data, "use_temperature"):
                    r2 = c.row(align=True)
                    r2.prop(ob.data, "use_temperature", text="")
                    r2.prop(ob.data, "temperature")
                box.label(text="Move it with G in the viewport, or drag its Aim empty", icon="ORIENTATION_GIMBAL")


class PG_PT_look(_Sub, bpy.types.Panel):
    bl_label = "Look"

    def draw(self, context):
        s = find_plane(context).asena
        lay = self.layout
        lay.use_property_split = True
        lay.prop(s, "keep_look")
        c = lay.column()
        c.enabled = s.keep_look
        c.prop(s, "original_strength", slider=True)
        lay.prop(s, "normal_strength", slider=True)
        lay.prop(context.scene.view_settings, "exposure")
        lay.prop(s, "use_alpha")


class PG_PT_depth(_Sub, bpy.types.Panel):
    bl_label = "Depth & Camera"
    bl_options = {"DEFAULT_CLOSED"}

    def draw(self, context):
        s = find_plane(context).asena
        lay = self.layout
        lay.use_property_split = True
        lay.prop(s, "use_depth")
        c = lay.column()
        c.enabled = s.use_depth
        c.prop(s, "depth_strength", slider=True)
        c.prop(s, "resolution")
        lay.prop(s, "camera_type")


class PG_PT_render(_Sub, bpy.types.Panel):
    bl_label = "Render"
    bl_options = {"DEFAULT_CLOSED"}

    def draw(self, context):
        lay = self.layout
        sc = context.scene
        lay.prop(sc.render, "engine", text="Engine")
        lay.prop(sc.render, "filepath", text="")
        row = lay.row(align=True)
        row.scale_y = 1.3
        row.operator("asena.render", text="Render Frame", icon="RENDER_STILL").animation = False
        row.operator("asena.render", text="Render Shot", icon="RENDER_ANIMATION").animation = True


class PG_Prefs(bpy.types.AddonPreferences):
    bl_idname = __package__
    passgen_path: StringProperty(name="Engine (optional)", subtype="FILE_PATH",
                                 description="Leave empty to use the installed Asena Relight app. Or point to passgen.exe / engine/passgen.js")

    def draw(self, context):
        lay = self.layout
        cmd, why = find_engine(context)
        lay.label(text=f"Engine: {'found' if cmd else why}", icon="CHECKMARK" if cmd else "ERROR")
        lay.prop(self, "passgen_path")


def menu_import(self, context):
    self.layout.operator(PG_OT_import.bl_idname, text="Asena Passes (.zip)")


CLASSES = (AsenaSettings, PG_OT_import, PG_OT_generate, PG_OT_apply_look, PG_OT_add_light, PG_OT_light_op, PG_OT_render,
           PG_PT_panel, PG_PT_looks, PG_PT_lights, PG_PT_look, PG_PT_depth, PG_PT_render, PG_Prefs)


def register():
    for c in CLASSES:
        bpy.utils.register_class(c)
    bpy.types.Object.asena = bpy.props.PointerProperty(type=AsenaSettings)
    bpy.types.TOPBAR_MT_file_import.append(menu_import)


def unregister():
    bpy.types.TOPBAR_MT_file_import.remove(menu_import)
    del bpy.types.Object.asena
    for c in reversed(CLASSES):
        bpy.utils.unregister_class(c)
