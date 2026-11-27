"""Asena Relight: import a pass set (zip or folder) as a relightable, depth-displaced plane."""

bl_info = {
    "name": "Asena Relight",
    "author": "Asena",
    "version": (0, 1, 0),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar (N) > Asena",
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
         for i, k in enumerate(["source", "basecolor", "normal", "roughness", "specular", "metallic", "alpha"])}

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
    depth_strength: FloatProperty(name="Depth Strength", default=0.3, min=0, soft_max=2, update=update_settings)
    use_depth: BoolProperty(name="Depth", default=True, update=update_settings)
    resolution: IntProperty(name="Mesh Resolution", default=3, min=0, max=6, update=update_settings,
                            description="Subdivision level: rows = 32 x 2^level")
    keep_look: BoolProperty(name="Keep Original Look", default=True, update=update_settings,
                            description="On: footage stays identical, lights add on top. Off: full PBR relight from base colour")
    original_strength: FloatProperty(name="Original Brightness", default=1.0, min=0, soft_max=2, update=update_settings)
    normal_strength: FloatProperty(name="Normal Strength", default=1.0, min=0, soft_max=2, update=update_settings)
    use_alpha: BoolProperty(name="Use Alpha", default=True, update=update_settings)
    camera_type: EnumProperty(name="Camera", items=[("ORTHO", "Orthographic", "Framing never shifts"),
                                                     ("PERSP", "Perspective", "Real parallax when orbiting")],
                              default="ORTHO", update=update_settings)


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
    """Generate passes from a video, then import the result"""
    bl_idname = "asena.generate"
    bl_label = "Generate From Video"
    filter_glob: StringProperty(default="*.mp4;*.mov;*.avi;*.mkv;*.webm;*.png", options={"HIDDEN"})
    _timer = None

    def execute(self, context):
        exe = context.preferences.addons[__package__].preferences.passgen_path
        if not exe or not os.path.exists(bpy.path.abspath(exe)):
            self.report({"ERROR"}, "Set the engine path in the add-on preferences")
            return {"CANCELLED"}
        exe = bpy.path.abspath(exe)
        self.out = os.path.splitext(self.filepath)[0] + "_passes"
        cmd = ["node", exe] if exe.lower().endswith(".js") else [exe]
        cmd += ["generate", self.filepath, "-o", self.out]
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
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


class PG_OT_add_light(bpy.types.Operator):
    """Add a light aimed at the plane"""
    bl_idname = "asena.add_light"
    bl_label = "Add Light"
    kind: EnumProperty(items=[("POINT", "Point", ""), ("SUN", "Sun", ""), ("SPOT", "Spot", ""), ("AREA", "Area", "")])

    def execute(self, context):
        data = bpy.data.lights.new(f"PG_{self.kind.title()}", self.kind)
        data.energy = {"POINT": 50, "SUN": 2, "SPOT": 100, "AREA": 80}[self.kind]
        ob = bpy.data.objects.new(data.name, data)
        ob.location = (1.5, 1.5, 2.0)
        context.collection.objects.link(ob)
        con = ob.constraints.new("TRACK_TO")  # always faces the plane while you drag it
        con.target = context.active_object if context.active_object and context.active_object.asena.is_passgen else None
        con.track_axis, con.up_axis = "TRACK_NEGATIVE_Z", "UP_Y"
        return {"FINISHED"}


# ---------------------------------------------------------------- UI

class PG_PT_panel(bpy.types.Panel):
    bl_label = "Asena Relight"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Asena"

    def draw(self, context):
        lay = self.layout
        col = lay.column(align=True)
        col.operator("asena.generate", icon="RENDER_ANIMATION")
        col.operator("asena.import_passes", icon="IMPORT")
        ob = context.active_object
        if not (ob and ob.asena.is_passgen):
            lay.label(text="Select an Asena plane to edit it")
            return
        s = ob.asena
        box = lay.box()
        box.prop(s, "keep_look")
        if s.keep_look:
            box.prop(s, "original_strength")
        box = lay.box()
        row = box.row(); row.prop(s, "use_depth"); row.prop(s, "use_alpha")
        sub = box.column(); sub.enabled = s.use_depth
        sub.prop(s, "depth_strength"); sub.prop(s, "resolution")
        box.prop(s, "normal_strength")
        box.prop(s, "camera_type")
        box = lay.box()
        box.label(text="Add Light")
        row = box.row(align=True)
        for k, ic in (("POINT", "LIGHT_POINT"), ("SUN", "LIGHT_SUN"), ("SPOT", "LIGHT_SPOT"), ("AREA", "LIGHT_AREA")):
            row.operator("asena.add_light", text="", icon=ic).kind = k


class PG_Prefs(bpy.types.AddonPreferences):
    bl_idname = __package__
    passgen_path: StringProperty(name="Engine: passgen.exe or engine/passgen.js", subtype="FILE_PATH")

    def draw(self, context):
        self.layout.prop(self, "passgen_path")


def menu_import(self, context):
    self.layout.operator(PG_OT_import.bl_idname, text="Asena Passes (.zip)")


CLASSES = (AsenaSettings, PG_OT_import, PG_OT_generate, PG_OT_add_light, PG_PT_panel, PG_Prefs)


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
