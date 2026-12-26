"""Build a self-contained, silent Blender 5 koi study.

    KOI_OUTPUT_DIR=./renders blender -b --factory-startup -t 2 \
        --python-exit-code 1 -P scripts/build_koi_blender.py

KOI_PREVIEW_ONLY=1 renders a still instead of the movie. KOI_WIDTH,
KOI_SAMPLES and KOI_THREADS limit render cost. KOI_OVERLAY_ONLY=1 keeps
the aquarium geometry out of the render for a separate black-matte test.
All materials and meshes are procedural. No input files are required.
"""
from __future__ import annotations

import math
import os
from pathlib import Path
import random
import tempfile

import bpy
import numpy as np
from mathutils import Vector

PI = math.pi
TAU = math.tau
sin, cos, exp, atan2 = math.sin, math.cos, math.exp, math.atan2
FPS, SECONDS = 24, 12
FRAMES = FPS * SECONDS
WIDTH = int(os.environ.get("KOI_WIDTH", "1280"))
SAMPLES = int(os.environ.get("KOI_SAMPLES", "8"))
THREADS = int(os.environ.get("KOI_THREADS", "2"))
PREVIEW = os.environ.get("KOI_PREVIEW_ONLY") == "1"
OVERLAY = os.environ.get("KOI_OVERLAY_ONLY") == "1"
OUTPUT = Path(os.environ.get("KOI_OUTPUT_DIR", "output/koi-study")).expanduser().resolve()
rng = random.Random(2317)

# Size, depth, tail cycles per loop, phase, then the individual path.
# The first and third fish turn counter-clockwise, the gold fish clockwise.
FISH = (
    ("Kohaku", 1.06, -.424, 11, .70,
     (-1.4844, .3172, 2.9458, 1.8887, -.1251, 1.1698, 1, .1579, 1.7166)),
    ("Yamabuki", .91, -.518, 13, 2.26,
     (1.449, -.0226, 2.3565, 1.8737, .6246, 5.1695, -1, .1976, .4534)),
    ("Sanke", .79, -.594, 15, 4.16,
     (-.5537, 1.0089, 3.0338, 1.8697, .1877, 5.1853, 1, .1706, 3.0179)),
)
# y, half-width, half-height and height of the medial axis. Local +Y is forward.
PROFILE = np.array([
    (-1.16, .048, .085, .000), (-1.05, .073, .109, .005),
    (-.88, .108, .147, .010), (-.68, .166, .199, .012),
    (-.45, .227, .269, .021), (-.16, .282, .317, .023),
    (.12, .306, .327, .018), (.33, .305, .302, .018),
    (.52, .284, .255, .012), (.69, .235, .198, .001),
    (.81, .196, .152, -.014), (.90, .146, .114, -.026),
    (.958, .085, .075, -.039), (.988, .043, .045, -.046),
])
# All thin fins have enough rows to follow the same skinning as the tail stalk.
JOINTS = [.54, .34, .15, -.04, -.22, -.4, -.58, -.75, -.91, -1.06,
          -1.19, -1.33, -1.47, -1.60, -1.75, -1.91]
SPINE = ["Vertebra.%02d" % i for i in range(len(JOINTS)-1)]


def clamp(a, lo=0., hi=1.):
    return min(hi, max(lo, a))


def smooth(a, b, x):
    u = clamp((x-a)/(b-a))
    return u*u*(3-2*u)


def mix(a, b, k):
    return tuple(p+(q-p)*k for p, q in zip(a, b))


def tone(color, factor):
    return tuple(c*factor for c in color)


def profile(y):
    # Cubic Hermite interpolation of the designed cross sections.
    i = int(np.clip(np.searchsorted(PROFILE[:, 0], y)-1, 0, len(PROFILE)-2))
    a, b = PROFILE[i], PROFILE[i+1]
    left, right = PROFILE[max(0, i-1)], PROFILE[min(len(PROFILE)-1, i+2)]
    h = b[0]-a[0]
    u = clamp((y-a[0])/h)
    m = (b-left)*(h/(b[0]-left[0]))
    n = (right-a)*(h/(right[0]-a[0]))
    v = a*(1-3*u*u+2*u**3) + b*(3*u*u-2*u**3)
    return (v+m*u*(1-u)**2+n*u*u*(u-1))[1:]


def positions(path, t):
    x, y, rx, ry, roll, phase, direction, tempo, seed = path
    a = TAU*t
    b = direction*a+phase+tempo*sin(a+seed)+.07*sin(2*a-seed)
    db = TAU*(direction+tempo*cos(a+seed)+.14*cos(2*a-seed))
    px, py = rx*cos(b)+.085*sin(2*b+seed), ry*sin(b)+.115*cos(2*b-seed)
    vx = (-rx*sin(b)+.17*cos(2*b+seed))*db
    vy = (ry*cos(b)-.23*sin(2*b-seed))*db
    cr, sr = cos(roll), sin(roll)
    dx, dy = cr*vx-sr*vy, sr*vx+cr*vy
    # A positive Z rotation takes local +Y to (-sin(yaw), cos(yaw)).
    return x+px*cr-py*sr, y+px*sr+py*cr, atan2(-dx, dy), math.hypot(dx, dy)


def wrap(angle):
    return atan2(sin(angle), cos(angle))


def new_object(name, data, collection=None):
    obj = bpy.data.objects.new(name, data)
    (collection or bpy.context.scene.collection).objects.link(obj)
    return obj


class Material:
    """Small socket helpers for procedural surface networks."""
    def __init__(self, name, base=(.4, .4, .4), rough=.36, metallic=0):
        self.mat = bpy.data.materials.new(name)
        if not self.mat.node_tree:
            self.mat.use_nodes = True
        self.nodes = self.mat.node_tree.nodes
        self.links = self.mat.node_tree.links
        self.nodes.clear()
        self.out = self.node("OutputMaterial", 5, 0)
        self.bsdf = self.node("BsdfPrincipled", 4, 0)
        self.set(self.bsdf, "Base Color", (*base, 1))
        self.set(self.bsdf, "Roughness", rough)
        self.set(self.bsdf, "Metallic", metallic)
        self.set(self.out, "Surface", self.bsdf.outputs[0])

    def node(self, kind, x, y):
        node = self.nodes.new("ShaderNode"+kind)
        node.location = (x*220, y*270)
        return node

    def set(self, dest, slot, value):
        if isinstance(value, bpy.types.NodeSocket):
            self.links.new(value, dest.inputs[slot])
        else:
            dest.inputs[slot].default_value = value

    def math(self, op, a, b, x, y):
        n = self.node("Math", x, y)
        n.operation = op
        self.set(n, 0, a)
        self.set(n, 1, b)
        return n.outputs[0]

    def combine(self, mode, a, b, factor, x, y):
        n = self.node("MixRGB", x, y)
        n.blend_type = mode
        self.set(n, 0, factor)
        self.set(n, 1, a)
        self.set(n, 2, b)
        return n.outputs[0]

    def ramp(self, value, stops, x, y):
        ramp = self.node("ValToRGB", x, y)
        self.set(ramp, "Fac", value)
        colors = ramp.color_ramp
        colors.interpolation = 'EASE'
        for i, (p, c) in enumerate(stops):
            key = colors.elements[i] if i < 2 else colors.elements.new(p)
            key.position, key.color = p, (*c, 1.)
        return ramp.outputs[0]

    def noise(self, point, scale, detail, distortion, x, y):
        tex = self.node("TexNoise", x, y)
        self.set(tex, "Vector", point)
        self.set(tex, "Scale", scale)
        self.set(tex, "Detail", detail)
        self.set(tex, "Distortion", distortion)
        return tex.outputs["Fac"]

    def bump(self, h, scale, strength, x, y):
        node = self.node("Bump", x, y)
        self.set(node, "Height", h)
        self.set(node, "Strength", strength)
        self.set(node, "Distance", scale)
        self.set(self.bsdf, "Normal", node.outputs[0])

    def moving_point(self, point, length, phase, x, y):
        n = self.node("VectorMath", x, y)
        n.operation = "ADD"
        self.set(n, 0, point)
        slot = n.inputs[1]
        for f in range(0, FRAMES+1, 6):
            t = TAU*f/FRAMES+phase
            slot.default_value = (length*cos(t), length*.77*sin(t), length*.26*sin(2*t))
            slot.keyframe_insert(data_path="default_value", frame=f+1)
        return n.outputs[0]

    def dapple(self, color, weight):
        # Light shafts move in world coordinates as the fish pass beneath them.
        p = self.node("NewGeometry", -5, 4).outputs["Position"]
        drift = self.moving_point(p, .46, .71, -4, 4)
        n = self.noise(drift, .58, 3.4, .30, -3, 4)
        patches = self.ramp(n, [(.31, (.21, .38, .40)), (.50, (.67, .81, .72)),
                                (.62, (1.32, 1.15, .91))], -2, 4)
        a = self.noise(drift, 2.2, 1.7, .49, -3, 2.6)
        caustics = self.ramp(a, [(.434, (.915, .97, .98)), (.468, (1.99, 1.83, 1.63)),
                                (.509, (.96, 1., 1.))], -2, 2.6)
        light = self.combine("MULTIPLY", patches, caustics, .67, 0, 3.1)
        tinted = self.combine("MULTIPLY", color, light, weight, 2, 1.25)
        self.set(self.bsdf, "Base Color", tinted)


def fish_material():
    m = Material("Nacre | pigment, staggered scale rows and moving sunlight", rough=.345, metallic=.055)
    paint = m.node("VertexColor", -5, 1)
    paint.layer_name = "Pigment"
    # Each row is shifted by half a scale. The perimeter describes a curved
    # cycloid lip instead of a rectangular noise grid. UVs stay on the body.
    uv = m.node("TexCoord", -10, -2).outputs['UV']
    sep = m.node("SeparateXYZ", -9, -2)
    m.set(sep, 0, uv)
    u, v = sep.outputs[0], sep.outputs[1]
    row = m.math("FLOOR", v, 0, -8, -1.4)
    shift = m.math("MULTIPLY", row, .5, -7, -1.4)
    part = m.math("FRACT", v, 0, -8, -2.5)
    diff = m.math("SUBTRACT", part, .5, -7, -2.5)
    curve = m.math("MULTIPLY", diff, diff, -6, -2.5)
    curve = m.math("MULTIPLY", curve, 1.72, -5, -2.5)
    phase = m.math("ADD", u, shift, -5, -1.4)
    phase = m.math("ADD", phase, curve, -4, -1.7)
    edge = m.math("FRACT", phase, 0, -3, -1.7)
    # The head is smooth. The alpha channel carries scale strength only.
    facets = m.ramp(edge, [(.00, (.53, .56, .57)), (.15, (.94, .93, .89)),
                           (.76, (1.02, 1.01, .97)), (.96, (1.37, 1.31, 1.12))], -2, -.4)
    tint = m.combine('MULTIPLY', paint.outputs[0], facets, paint.outputs[1], 0, .5)
    m.dapple(tint, .52)
    m.bump(m.math('MULTIPLY', edge, paint.outputs[1], -1, -1.7), .004, .192, 2, -1.1)
    m.set(m.bsdf, "Coat Weight", .21)
    m.set(m.bsdf, "Coat Roughness", .21)
    return m.mat


def fin_material():
    m = Material("Ray-finned membrane | ivory at the tips", rough=.39)
    vc = m.node("VertexColor", 0, 0)
    vc.layer_name = "Pigment"
    m.set(m.bsdf, "Base Color", vc.outputs[0])
    m.set(m.bsdf, "Alpha", vc.outputs[1])
    m.set(m.bsdf, "Coat Weight", .14)
    m.mat.surface_render_method = "BLENDED"
    m.mat.use_backface_culling = False
    return m.mat


def mesh(name, vertices, faces, material, parent=None, weights=None, colors=None, uvs=None):
    data = bpy.data.meshes.new(name)
    data.from_pydata(vertices, [], faces)
    data.update()
    obj = new_object(name, data, parent.users_collection[0] if parent else None)
    data.materials.append(material)
    for p in data.polygons:
        p.use_smooth = True
    if colors is not None:
        attr = data.color_attributes.new(name="Pigment", type='FLOAT_COLOR', domain='POINT')
        attr.data.foreach_set('color', np.asarray(colors, dtype=np.float32).reshape(-1))
    if uvs is not None:
        layer = data.uv_layers.new(name="Anatomy")
        indices = np.empty(len(data.loops), dtype=np.int32)
        data.loops.foreach_get('vertex_index', indices)
        values = np.asarray(uvs, dtype=np.float32)[indices]
        layer.data.foreach_set('uv', values.reshape(-1))
    if parent:
        obj.parent = parent
        groups = {}
        for vi, blend in enumerate(weights or [{"Head": 1.}]*len(vertices)):
            for bone, strength in blend.items():
                if strength <= .00001:
                    continue
                if bone not in groups:
                    groups[bone] = obj.vertex_groups.new(name=bone)
                groups[bone].add([vi], strength, 'REPLACE')
        skin = obj.modifiers.new("Swim | continuous spine", "ARMATURE")
        skin.object = parent
        skin.use_deform_preserve_volume = True
    return obj


def grid(cols, rows):
    return [(j*cols+i, j*cols+i+1, (j+1)*cols+i+1, (j+1)*cols+i)
            for j in range(rows-1) for i in range(cols-1)]


def ellipsoid(name, rig, center, scale, mat, bone='Head', seg=18, rings=10):
    xyz, faces = [], []
    for j in range(rings+1):
        a = PI*(j/rings-.5)
        for i in range(seg):
            b = TAU*i/seg
            xyz.append((center[0]+scale[0]*cos(a)*cos(b), center[1]+scale[1]*cos(a)*sin(b),
                        center[2]+scale[2]*sin(a)))
            if j < rings:
                v = seg*j+i
                w = seg*j+(i+1) % seg
                faces.append((v, w, w+seg, v+seg))
    return mesh(name, xyz, faces, mat, rig, [{bone: 1.}]*len(xyz))


def tube(name, rig, path, widths, mat, bone="Head"):
    points = [Vector(p) for p in path]
    verts = []
    for i, p in enumerate(points):
        axis = (points[min(i+1, len(path)-1)]-points[max(0, i-1)]).normalized()
        side = axis.cross(Vector((0, 0, 1)))
        if side.length < .01:
            side = axis.cross(Vector((0, 1, 0)))
        side.normalize()
        normal = axis.cross(side)
        for j in range(9):
            a = TAU*j/8
            verts.append(tuple(p+widths[i]*(side*cos(a)+normal*sin(a))))
    return mesh(name, verts, grid(9, len(path)), mat, rig, [{bone: 1.}]*len(verts))


def skin_weights(y):
    if y > JOINTS[0]:
        gradient = .5*(1.-smooth(.54, .63, y))
        return {"Head": 1.-gradient, SPINE[0]: gradient}
    for i, (a, b) in enumerate(zip(JOINTS, JOINTS[1:])):
        if b <= y <= a:
            f = (a-y)/(a-b)
            left = SPINE[i-1] if i else "Head"
            right = SPINE[min(i+1, len(SPINE)-1)]
            if f < .5:
                return {left: .5-f, SPINE[i]: .5+f}
            if right != SPINE[i]:
                return {SPINE[i]: 1.5-f, right: f-.5}
    return {SPINE[-1]: 1.}


def rig_for(name):
    collection = bpy.data.collections.new(name+" | skeleton and skin")
    bpy.context.scene.collection.children.link(collection)
    data = bpy.data.armatures.new(name+" | carp")
    rig = new_object(name, data, collection)
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')

    def bone(label, head, tail, parent=None):
        b = data.edit_bones.new(label)
        b.head, b.tail = head, tail
        b.align_roll(Vector((0, 0, 1)))
        if parent:
            b.parent = data.edit_bones[parent]
        return b

    bone("Head", (0, .54, 0), (0, .98, 0))
    for i, b in enumerate(SPINE):
        v = bone(b, (0, JOINTS[i], 0), (0, JOINTS[i+1], 0), SPINE[i-1] if i else "Head")
        v.use_connect = i > 0
    for side, sign in (("L", -1), ("R", 1)):
        bone("Pectoral."+side, (sign*.237, .355, -.094), (sign*.62, .1, -.14), SPINE[0])
        bone("Fin tip."+side, (sign*.42, .22, -.148), (sign*.63, .094, -.159), "Pectoral."+side)
        bone("Pelvic."+side, (sign*.139, -.50, -.142), (sign*.318, -.72, -.148), SPINE[5])
        bone("Gill."+side, (sign*.201, .654, .01), (sign*.27, .45, .01), "Head")
    bone("Jaw", (0, .85, -.092), (0, .998, -.098), "Head")
    bpy.ops.object.mode_set(mode="OBJECT")
    rig.select_set(False)
    data.display_type = "STICK"
    rig.show_in_front = False
    return rig


def paint_fish(kind, x, y, z, a):
    # The colour field is bound to undeformed anatomy. Asymmetry in both the
    # visible side and the dorsal line avoids mirrored or floating markings.
    ivory = (.748, .735, .646)
    red = (.76, .064, .017)
    gold = (.92, .457, .022)
    orange = (.89, .169, .025)
    sumi = (.018, .031, .039)
    blot = .45*sin(29*x+17*y-14*z)+.23*cos(38*y+27*z)+.19*sin(47*x-24*y+40*z)
    grit = sin(125*y+15*sin(a)+10*x)*cos(53*x+40*z-13*y)
    def patch(cx, cy, rx, ry, shift=0.):
        d = ((x-cx+shift*z)/rx)**2+((y-cy-.12*x)/ry)**2
        return 1.-smooth(.78, 1.14, d+.49*blot+.21*grit)
    dorsal = smooth(-.57, .24, cos(a))
    if kind == 0:
        mask = max(patch(-.045, .688, .185, .176, .08), patch(.133, .281, .246, .219, .12),
                   patch(-.137, -.047, .213, .125), patch(.057, -.455, .217, .216, .18),
                   patch(-.090, -.784, .112, .154))
        base = mix(ivory, red, mask*dorsal)
    elif kind == 1:
        w = smooth(-.7, .79, cos(a)+.2*blot)
        base = mix((.94, .735, .334), gold, w)
        base = mix(base, (1., .689, .095), .45*patch(.062, .724, .116, .167))
        base = tone(base, .87+.11*grit*smooth(.67, -.15, y)+.10*blot)
    else:
        red_mask = max(patch(-.03, .707, .207, .165), patch(-.143, .24, .151, .288),
                       patch(.119, -.19, .237, .179), patch(-.035, -.62, .17, .22))
        ink_mask = max(patch(.112, .334, .113, .115), patch(-.204, -.20, .117, .12),
                       patch(-.032, -.462, .109, .098), patch(.015, -.869, .103, .109),
                       patch(.252, .09, .053, .099))
        base = mix(mix(ivory, orange, red_mask*dorsal), sumi, ink_mask*dorsal)
    base = tone(base, .89+.094*cos(a)+.044*blot+.036*grit)
    scales = .76*(1.-smooth(.365, .64, y))*smooth(-1.16, -.89, y)
    return (*base, scales)


def body_geometry(rig, kind, material):
    seg, rows = 72, 94
    xyz, pigment, weights, uv = [], [], [], []
    for j in range(rows):
        y = -1.16+2.148*j/(rows-1)
        rx, rz, middle = profile(y)
        for i in range(seg+1):
            a = TAU*(i/seg-.5)
            # The underside flattens and the shoulders broaden before the operculum.
            x = rx*sin(a)*(1.-.063*cos(a))
            z = middle+rz*cos(a)*(1.-.054*max(0., -cos(a)))
            xyz.append((x, y, z))
            pigment.append(paint_fish(kind, x, y, z, a))
            weights.append(skin_weights(y))
            uv.append(((.62-y)*11.7, i/seg*23))
    faces = grid(seg+1, rows)
    faces.extend([tuple(reversed(range(seg))), tuple((rows-1)*(seg+1)+k for k in range(seg))])
    mesh(rig.name+" | body", xyz, faces, material, rig, weights, pigment, uv)


def features(rig, mats):
    for side, sign in (("L", -1), ("R", 1)):
        # Small lateral eyes sit in the skull rather than on top of it.
        prefix = rig.name+' | '+side+' '
        eye = (.184*sign, .772, .052)
        ellipsoid(prefix+"socket", rig, eye, (.039, .047, .036), mats['bronze'])
        ellipsoid(prefix+"iris", rig, (.196*sign, .779, .063), (.029, .032, .029), mats['iris'])
        ellipsoid(prefix+"pupil", rig, (.211*sign, .788, .070), (.015, .021, .019), mats['black'])
        ellipsoid(prefix+"cornea", rig, (.219*sign, .795, .079), (.005, .006, .005), mats['pearl'], seg=10, rings=6)
        ellipsoid(prefix+"nostril", rig, (.094*sign, .897, .054), (.009, .017, .007), mats['bronze'], seg=10, rings=6)
        points = []
        for i in range(19):
            t = i/18
            y = .507+.1*(t-.33)**2-.030*sin(t*PI)
            a = .76+1.68*t
            rx, rz, middle = profile(y)
            points.append((sign*(rx+.004)*sin(a)*(1.-.063*cos(a)), y,
                           middle+(rz+.004)*cos(a)*(1.-.054*max(0., -cos(a)))))
        tube(prefix+"operculum", rig, points, [.0012+.0026*sin(PI*i/18) for i in range(19)],
             mats['crease'], "Gill."+side)
        for i in range(2):
            length = .096 if i else .073
            pts = []
            for j in range(11):
                t = j/10
                pts.append((sign*(.086+length*(1.-(1.-t)**2)), .955-.143*t*t+.02*sin(t*PI)-i*.065,
                            -.042-.028*t-.031*i-.026*sin(t*PI)))
            tube(prefix+"barbel", rig, pts, [.0064*(1.-.91*j/10) for j in range(11)], mats['lip'])
    ellipsoid(rig.name+" | buccal cavity", rig, (0, .985, -.052), (.068, .016, .022), mats['crease'])
    for upper in (True, False):
        pts = []
        for j in range(17):
            u = j/8-1.
            pts.append((u*.080, .961+.046*(1.-u*u), -.049+(.016 if upper else -.015)*(1.-u*u)))
        tube(rig.name+" | lip", rig, pts, [.004+.008*sin(PI*j/16) for j in range(17)],
             mats["lip"], "Head" if upper else "Jaw")


def fins(rig, kind, mat):
    base = [(.64, .549, .386), (.78, .47, .121), (.60, .537, .418)][kind]

    def membrane(label, rays, fn, density=.78):
        xyz, colors, weights = [], [], []
        columns, rows = rays*6+1, 19
        for j in range(rows):
            extension = j/(rows-1)
            for k in range(columns):
                u = k/(columns-1)
                rib = (.5+.5*cos(TAU*rays*u))**4
                point, w = fn(u, extension, rib)
                xyz.append(point)
                weights.append(w)
                shade = (.601+.302*rib+.143*extension+.087*cos(TAU*3*u))
                c = mix(base, (1., .903, .761), extension*.405)
                if kind == 2 and label.startswith("Pectoral"):
                    shade *= .48+.52*smooth(.04, .55, extension)
                alpha = clamp(density-.31*extension+.159*rib, .208, .924)
                colors.append((*tone(c, shade), alpha))
        mesh(rig.name+" | "+label, xyz, grid(columns, rows), mat, rig, weights, colors)

    def caudal(u, r, rib):
        # A single thin vertical fork, with rounded lobe tips and a softer
        # shorter central membrane. All rows are bound to the end of the spine.
        s = 2.*u-1.
        tip = .427+.264*exp(-((abs(s)-.795)/.336)**2)+.028*s
        y = -1.068-r*(tip+.037*abs(s)+.008*rib)
        z = s*(.078+.287*r+.033*sin(r*PI))+.025*r*r
        x = r*(.095*s+.022*sin(PI*s)+.004*rib)+.025*sin(PI*r)
        return (x, y, z), skin_weights(y)

    def dorsal(u, r, rib):
        y = .30-1.145*u-r*(.145-.096*u)
        _, rz, mid = profile(y)
        h = (.087+.105*exp(-((u-.12)/.16)**2))*sin(PI*u)**.46
        return (.017*r*sin(u*PI)+.008*r*rib, y, mid+rz-.014+r*(.021+h)), skin_weights(y)

    def anal(u, r, rib):
        y = -.586-.285*u-r*.152
        _, rz, mid = profile(y)
        return (.011*r*rib, y, mid-rz+.023-r*(.036+.098*sin(PI*u))), skin_weights(y)

    membrane("Caudal fan", 20, caudal, .889)
    membrane("Dorsal ridge", 16, dorsal, .664)
    membrane("Anal fin", 8, anal, .69)
    for side, sign in (("L", -1), ("R", 1)):
        for pelvic in (False, True):
            label = ("Pelvic." if pelvic else "Pectoral.")+side

            def paired(u, r, rib):
                reach = (.249+.172*sin(u*PI+.124)-.108*u)*(.61 if pelvic else 1.)
                x = (.13 if pelvic else .223)+reach*r-.024*u+.004*rib*r
                y = (-.421 if pelvic else .453)-u*(.139 if pelvic else .173)
                y -= r*(.092+.333*u**1.13)*(.78 if pelvic else 1.)
                z = (-.132 if pelvic else -.087)-.054*r-.037*sin(PI*r)+.026*sin(u*PI)*r+.004*rib*r
                blend = smooth(.0, .31, r)
                w = {b: v*(1.-blend) for b, v in skin_weights(y).items()}
                if pelvic:
                    w[label] = blend
                else:
                    fold = smooth(.42, 1.0, r)
                    w[label] = blend*(1.-fold)
                    w["Fin tip."+side] = blend*fold
                return (sign*x, y, z), w
            membrane(label, 9 if pelvic else 13, paired, .606)


def create_fish(kind, mats):
    name, size, depth, beats, seed, path = FISH[kind]
    rig = rig_for(name)
    body_geometry(rig, kind, mats["body"])
    features(rig, mats)
    fins(rig, kind, mats["fin"])
    # The pivot is immediately aft of the gill plate. This is the tracking
    # point whose actual direction of travel must equal the local +Y axis.
    from mathutils import Matrix
    shift = Matrix.Translation((0, -.46, 0))
    rig.data.transform(shift)
    for obj in rig.children:
        obj.data.transform(shift)
    rig.scale = (size,)*3
    rig["tail_cycles"] = beats
    rig["forward_axis"] = "+Y"
    rig["rest_depth"] = depth
    rig.rotation_mode = 'XYZ'
    for b in rig.pose.bones:
        b.rotation_mode = 'XYZ'

    def pose(name, angles, frame):
        b = rig.pose.bones[name]
        b.rotation_euler = angles
        b.keyframe_insert(data_path="rotation_euler", frame=frame, group=name)

    last = None
    # Include the first pose again just beyond the end of the playback range.
    # The exported movie omits that extra frame, avoiding a pause at the seam.
    for k in range(FRAMES+1):
        t = k/FRAMES
        a, frame = TAU*t, k+1
        x, y, heading, speed = positions(path, t)
        if last is not None:
            heading = last+wrap(heading-last)
        last = heading
        z = depth+.023*sin(2*a+seed)+.005*sin(3*a-seed)
        pitch = atan2(TAU*(.046*cos(2*a+seed)+.015*cos(3*a-seed)), speed)
        phase = beats*a+seed+.61*sin(2*a+seed)+.19*sin(3*a)
        bank = -.115*path[6]+.051*sin(phase-.95)+.050*cos(2*a-seed)
        rig.location = (x, y, z)
        rig.rotation_euler = (pitch, bank, heading)
        rig.keyframe_insert(data_path="location", frame=frame, group="Swimming path")
        rig.keyframe_insert(data_path="rotation_euler", frame=frame, group="Swimming path")

        # Successive segments follow the path laid down by the front of the
        # fish. Add a travelling curvature wave, with amplitude increasing
        # toward the peduncle, rather than rotating the tail at a single hinge.
        head_yaw = .022*sin(phase+.1)
        pose("Head", (0, 0, head_yaw), frame)
        old_heading = head_yaw
        strength = .83+.13*cos(2*a+seed)+.075*cos(3*a-seed)
        for i, bone in enumerate(SPINE):
            d = .54-(JOINTS[i]+JOINTS[i+1])*.5
            lag = d*size/speed
            turns = [positions(path, t-lag*j/4)[2] for j in range(5)]
            curve = sum(wrap(b-a0) for a0, b in zip(turns, turns[1:]))
            curve = .97*math.tanh(.74*curve)
            amp = .029+.59*smooth(.19, 2.24, d)**1.6
            wave = phase-d*3.26
            local = curve+strength*amp*(sin(wave)+.094*sin(2*wave+.33))
            twist = .046*smooth(1.31, 2.12, d)*sin(wave-.8)
            pose(bone, (.0028*sin(a*2+d), twist, local-old_heading), frame)
            old_heading = local
        for side, sign in (("L", -1), ("R", 1)):
            beat = (6+kind)*a+.42*sign+seed+.27*cos(3*a)
            stroke = .17*sin(beat)+.036*sin(beat*2)
            lift = .218*cos(beat)+.032*sin(phase)
            pose("Pectoral."+side, (lift, sign*.12*sin(beat-.31), sign*stroke), frame)
            pose("Fin tip."+side, (.157*sin(beat-.52), sign*.093*cos(beat), sign*.062*sin(beat-.8)), frame)
            pose("Pelvic."+side, (lift*.55, sign*.064*sin(beat-1.), sign*stroke*.63), frame)
            breath = .017+.031*max(0., sin((9+kind)*a+seed))**2
            pose("Gill."+side, (0., 0., sign*breath), frame)
        gulp = max(0., sin(4*a+seed))**6*(.52+.48*sin(a+seed)**2)
        pose("Jaw", (-.036-.125*gulp, 0, 0), frame)
    return rig


def bed_material():
    m = Material("Pond bed | silt, jade stone and dappled light", rough=.92)
    p = m.node("NewGeometry", -6, 0).outputs["Position"]
    large = m.noise(p, .36, 4.4, .42, -5, .65)
    fine = m.noise(p, 4.6, 4.1, .17, -5, -.7)
    grit = m.noise(p, 73., 2.5, .03, -5, -1.9)
    moss = m.ramp(large, [(.24, (.012, .039, .037)), (.445, (.024, .090, .069)),
                         (.603, (.067, .156, .102)), (.72, (.103, .16, .084))], -3, .65)
    silt = m.ramp(fine, [(.15, (.25, .43, .31)), (.74, (1.12, 1.14, 1.09))], -3, -.7)
    shade = m.combine("MULTIPLY", moss, silt, .77, -1, 0)
    m.dapple(shade, .81)
    m.bump(m.math("ADD", fine, grit, -1, -1.4), .034, .47, 2, -1.5)
    return m.mat


def water_material():
    m = Material("Water | shifting reflections of the canopy", rough=.115, metallic=.17)
    p = m.node("NewGeometry", -7, 1).outputs["Position"]
    drift = m.moving_point(p, .596, .98, -6, 1.0)
    back = m.moving_point(p, .481, 3.72, -6, -.72)
    waves = m.noise(drift, 2.7, 3., .31, -5, 1.05)
    wind = m.noise(back, 1.37, 2.3, .32, -5, -.75)
    field = m.combine("ADD", waves, wind, .79, -3, -.7)
    leaves = m.noise(p, .39, 4.1, .44, -5, 2.6)
    mask = m.combine("MIX", leaves, field, .195, -2, 1.8)
    colors = m.ramp(mask, [(.28, (.003, .025, .018)), (.526, (.041, .105, .081)),
                           (.64, (.084, .19, .199)), (.71, (.168, .302, .336))], 0, 1.2)
    alpha = m.ramp(mask, [(.21, (.20,)*3), (.52, (.051,)*3), (.63, (.07,)*3),
                          (.75, (.161,)*3)], 0, 0)
    m.set(m.bsdf, "Base Color", colors)
    m.set(m.bsdf, "Alpha", alpha)
    m.set(m.bsdf, "IOR", 1.333)
    m.bump(field, .094, .67, 2, -.9)
    m.mat.surface_render_method = 'BLENDED'
    m.mat.use_transparent_shadow = True
    return m.mat


def stones_material():
    m = Material("Basalt | river polished and mottled", rough=.87)
    p = m.node("NewGeometry", -6, 0).outputs["Position"]
    shape = m.noise(p, 2.3, 5., .53, -5, 1.)
    grain = m.noise(p, 32., 2.1, .15, -5, -.8)
    rock = m.ramp(shape, [(.25, (.016, .032, .029)), (.53, (.035, .061, .053)),
                          (.67, (.087, .124, .074)), (.74, (.152, .143, .096))], -3, .9)
    m.dapple(rock, .68)
    m.bump(m.math("ADD", shape, grain, -2, -.71), .045, .55, 1, -.8)
    return m.mat


def pond_mesh():
    mesh("Dark shallows | below the moving shadows",
         [(-12, -11, -1.56), (12, -11, -1.56), (12, 12, -1.56), (-12, 12, -1.56)],
         [(0, 1, 2, 3)], bed_material())
    # Cluster the larger river stones near the banks. Smaller rounded gravel
    # remains visible beneath the fish at the open centre of the pool.
    mat = stones_material()
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=1)
    template = bpy.context.object
    sphere = [tuple(v.co) for v in template.data.vertices]
    polygons = [tuple(p.vertices) for p in template.data.polygons]
    bpy.data.objects.remove(template, do_unlink=True)
    rocks, faces = [], []
    spots = []
    # Loose clusters of gravel, interspersed with larger flat river stones.
    for cx, cy in [(-5.4, 2.95), (5.56, -2.27), (-5.63, -3.88), (4.89, 4.3)]:
        for _ in range(88):
            x, y = rng.gauss(cx, .96), rng.gauss(cy, .94)
            r = rng.uniform(.089, .87)*(.54+.46*clamp((abs(x)-3.1)/1.44))
            if any((x-xx)**2+(y-yy)**2<(.71*(r+rr))**2 for xx, yy, rr in spots):
                continue
            spots.append((x, y, r))
    for _ in range(35):
        cx, cy = rng.uniform(-6.34, 6.34), rng.uniform(-4.3, 4.7)
        size = rng.uniform(.035, .123)
        for _ in range(rng.randrange(3, 13)):
            r = size*rng.uniform(.26, 1.04)
            spots.append((rng.gauss(cx, 3*size), rng.gauss(cy, 2*size), r))
    for x, y, r in spots:
        a = rng.random()*TAU
        sy, sz = rng.uniform(.50, .92), rng.uniform(.23, .46)
        offset = len(rocks)
        for u, v, w in sphere:
            scale = r*(1.+.113*sin(2.96*u+a)*sin(4.7*v-a))*rng.uniform(.959, 1.041)
            rocks.append((x+scale*(cos(a)*u-sin(a)*v*sy), y+scale*(sin(a)*u+cos(a)*v*sy),
                          -1.554+min(scale*sz, .323)*(w+.115)))
        faces.extend(tuple(i+offset for i in f) for f in polygons)
    mesh("Submerged stones | mossy banks", rocks, faces, mat)

    # A smooth physical surface carries two small, travelling disturbances.
    nx, ny = 205, 145
    verts = [(-7.9+i*15.8/(nx-1), -5.65+j*11.3/(ny-1), .20) for j in range(ny) for i in range(nx)]
    water = mesh("Pool | low waves over the fish", verts, grid(nx, ny), water_material())
    water.visible_shadow = False
    water.shape_key_add(name='Water level')
    for name, fn in (("Swell A", sin), ("Swell B", cos)):
        key = water.shape_key_add(name=name)
        key.slider_min = -1.
        keys = []
        for x, y, z in verts:
            wave = .016*fn(4.8*x+1.9*y+.32*cos(y))+.007*fn(7.3*y-1.4*x)
            for cx, cy in ((-3.9, 1.35), (2.47, -2.18)):
                r = math.hypot(cx-x, cy-y)
                wave += .025*fn(24*r)*exp(-1.1*r)*smooth(0., .21, r)
            keys.append((x, y, z+wave))
        key.data.foreach_set('co', np.array(keys, dtype=np.float32).reshape(-1))
        for k in range(0, FRAMES+1, 3):
            theta = 5*TAU*k/FRAMES
            key.value = cos(theta) if fn is sin else -sin(theta)
            key.keyframe_insert(data_path="value", frame=k+1)


def water_grass():
    # Thin clumps rooted between the bank stones. Their centre ridge and
    # varying rake catch light differently along each blade.
    m = Material("Ribbon weed | shaded tips", rough=.55)
    pigment = m.node("VertexColor", -2, 0)
    pigment.layer_name = "Pigment"
    m.dapple(pigment.outputs[0], .50)
    points, weights, colors, faces = [], [], [], []
    for cx, cy, angle in [(-5.85, 3.12, -.68), (-4.94, 3.78, -.56), (-5.65, -1.36, .61),
                          (5.42, -2.85, 2.57), (5.92, -2.35, 2.26), (5.18, 3.85, -2.55),
                          (-4.11, -2.86, .85)]:
        for _ in range(rng.randint(9, 19)):
            a = angle+rng.uniform(-1.26, 1.26)
            length = rng.uniform(.41, 1.27)
            size = rng.uniform(.015, .044)
            twist = rng.uniform(-.51, .53)
            vigor = rng.uniform(.53, 1.23)
            start = len(points)
            ox, oy = cx+rng.uniform(-.08, .08), cy+rng.uniform(-.09, .09)
            for step in range(14):
                v = step/13
                radius = size*(1.-v**2)**.72*(.82+.32*sin(PI*v))
                phase = a+twist*v+.092*sin(7*v+a)
                d = length*v
                x, y = ox+cos(phase)*d, oy+sin(phase)*d
                z = -1.514+.334*(1.-(1.-v)**3)+.011*sin(7*v+twist)
                base = mix((.022, .056, .009), (.142, .240, .050), v**.8)
                for sign in (-1, 0, 1):
                    offset = sign*radius
                    points.append((x-sin(phase)*offset, y+cos(phase)*offset,
                                   z+radius*((.55 if sign == 0 else 0.)+.60*sign*sin(5*v+a))))
                    colors.append((*tone(base, vigor*(1.17 if sign == 0 else .77)), 1.))
                    weights.append(v*v)
            faces.extend(tuple(start+i for i in f) for f in grid(3, 14))
    obj = mesh("Bank | swaying ribbon weed", points, faces, m.mat, colors=colors)
    obj.shape_key_add(name='Rooted')
    key = obj.shape_key_add(name='Current')
    key.slider_min = -1.
    coords = [(x+.043*w*cos(y), y+.058*w*sin(x), z+.005*w) for (x,y,z),w in zip(points, weights)]
    key.data.foreach_set("co", np.array(coords, dtype=np.float32).reshape(-1))
    for k in range(0, FRAMES+1, 4):
        key.value = .69*sin(2*TAU*k/FRAMES)+.23*sin(5*TAU*k/FRAMES)
        key.keyframe_insert(data_path="value", frame=k+1)


def maple_leaves():
    # Seven palmate blades taper toward the tip, each side with small teeth.
    # The leaves are free to rock and drift independently on the water.
    palette = [(1., .283, .039), (.61, .068, .012), (.96, .51, .066), (.48, .066, .012)]
    materials = []
    for i, color in enumerate(palette):
        m = Material("Acer | autumn "+str(i), color, .57)
        m.set(m.bsdf, "Coat Weight", .16)
        materials.append(m.mat)
    sites = [(-4.87, 1.76, .18), (-4.3, 1.59, .115), (-3.72, 2.97, .225),
             (3.96, -2.63, .169), (4.44, -1.58, .239), (4.02, -1.9, .095),
             (1.35, 2.73, .128), (-2.34, -2.51, .139), (.36, -2.73, .120),
             (-4.6, -.63, .111), (3.38, 1.84, .152)]
    for i, (x, y, size) in enumerate(sites):
        verts, faces = [], []
        def face(v1, v2, v3):
            start = len(verts)
            verts.extend((v1, v2, v3))
            faces.append((start, start+1, start+2))
        for lobe in range(-3, 4):
            a = .70*lobe
            extent = 1.-.123*abs(lobe)+.047*sin(lobe*1.4+i)
            prev = (0., 0., 0.)
            for k in range(1, 18):
                d = k/17
                u, v = d*extent, (.189 if k % 2 else .144)*sin(PI*d)**.79*extent
                z = .12*d*d+.023*sin(a+5*d)
                mid = (u*sin(a), u*cos(a), z+.029)
                for sign in (-1., 1.):
                    edge = (u*sin(a)+sign*v*cos(a), u*cos(a)-sign*v*sin(a), z)
                    if k > 1:
                        face(prev, prior[sign], edge)
                    face(prev, edge, mid)
                    if k == 1 and sign < 0:
                        prior = {}
                    prior[sign] = edge
                prev = mid
        face((-.026, .12, .023), (.026, .12, .023), (0., -.65, .041))
        leaf = mesh("Japanese maple | %02d" % i, verts, faces, materials[i % 4])
        leaf.scale = (size,)*3
        phase = rng.random()*TAU
        for k in range(0, FRAMES+1, 8):
            a = phase+TAU*k/FRAMES
            leaf.location = (x+.104*cos(a), y+.083*sin(a+.45), .224+.007*sin(3*a))
            leaf.rotation_euler = (.053*sin(4*a), .041*cos(3*a), phase+.22*cos(a-.34))
            leaf.keyframe_insert(data_path="location", frame=k+1)
            leaf.keyframe_insert(data_path="rotation_euler", frame=k+1)


def lighting(scene):
    world = bpy.data.worlds.new("Garden canopy")
    scene.world = world
    if not world.node_tree:
        world.use_nodes = True
    sky = world.node_tree.nodes.get('Background')
    sky.inputs['Color'].default_value = (.174, .252, .261, 1)
    sky.inputs['Strength'].default_value = .40
    for name, position, energy, tint, radius in [
        ('Afternoon sun', (-4.24, 3.79, 8.3), 2.73, (1., .837, .668), .186),
        ('Sky through trees', (-3.8, -3.9, 8.4), 504, (.80, .942, 1.), 7.8),
        ('Water bounce', (3.5, 2.8, 4.1), 121, (.43, .774, .882), 4.9),
    ]:
        light = bpy.data.lights.new(name, "SUN" if radius < 1 else "AREA")
        obj = new_object(name, light)
        obj.location = position
        obj.rotation_euler = (-obj.location).to_track_quat('-Z', 'Y').to_euler()
        light.energy = energy
        light.color = tint
        if radius < 1:
            light.angle = radius
            light.use_shadow_jitter = True
        else:
            light.shape = "DISK"
            light.size = radius
            light.use_shadow = False
    cam = new_object("Quiet overlook", bpy.data.cameras.new("58 mm garden lens"))
    cam.data.lens = 58
    cam.data.sensor_width = 36
    scene.camera = cam
    for k in range(0, FRAMES+1, 6):
        a = TAU*k/FRAMES
        cam.location = (.103*sin(a), -9.10+.069*cos(a), 15.75+.044*sin(2*a))
        target = Vector((.066*sin(a+.55), .055*cos(a-.29), -.34))
        cam.rotation_euler = (target-cam.location).to_track_quat('-Z', 'Y').to_euler()
        cam.keyframe_insert(data_path="location", frame=k+1)
        cam.keyframe_insert(data_path="rotation_euler", frame=k+1)


def build_scene():
    # A factory-empty, background-only scene avoids mutating an open document.
    if not bpy.app.background:
        raise RuntimeError("Run Blender with --background --factory-startup")
    if not 320 <= WIDTH <= 3840 or WIDTH % 32 or not 1 <= SAMPLES <= 256 or not 1 <= THREADS <= 64:
        raise ValueError("Use KOI_WIDTH=320..3840 (multiples of 32), KOI_SAMPLES=1..256 and KOI_THREADS=1..64")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.edit.keyframe_new_interpolation_type = "LINEAR"
    bpy.context.preferences.filepaths.save_version = 0
    scene = bpy.context.scene
    scene.name = "Autumn | Three koi"
    scene.render.engine = 'BLENDER_EEVEE'
    scene.render.threads_mode = 'FIXED'
    scene.render.threads = THREADS
    scene.render.resolution_x, scene.render.resolution_y = WIDTH, WIDTH*9//16
    scene.render.resolution_percentage = 100
    scene.render.fps = FPS
    scene.frame_start, scene.frame_end = 1, FRAMES
    scene.eevee.taa_render_samples = SAMPLES
    scene.eevee.use_raytracing = False
    scene.render.film_transparent = False
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = .24
    lighting(scene)
    if not OVERLAY:
        pond_mesh()
        maple_leaves()
        water_grass()
    else:
        scene.world.node_tree.nodes.get("Background").inputs['Strength'].default_value = 0.
    mats = {"body": fish_material(), "fin": fin_material()}
    for key, color, rough in [('bronze', (.133, .065, .014), .23), ('iris', (.56, .328, .082), .22),
                              ('black', (.004, .006, .009), .12), ('pearl', (.939, .985, 1.), .07),
                              ('crease', (.199, .092, .036), .48), ('lip', (.80, .407, .209), .33)]:
        mats[key] = Material(key, color, rough).mat
    fish = [create_fish(i, mats) for i in range(len(FISH))]
    scene.frame_set(1)
    return scene, fish


def validate_scene(scene, rigs):
    """Check actual skinned vertices, including fins, on every rendered pose."""
    w = scene.render.resolution_x
    h = scene.render.resolution_y
    # Support intervals on any one separating axis suffice to prove that
    # two projected silhouettes are disjoint, even for concave geometry.
    angles = np.linspace(0., PI, 24, endpoint=False)
    axes = np.array([np.cos(angles), np.sin(angles)], dtype=np.float32)
    t_min, z_min, z_max = math.inf, math.inf, -math.inf
    d_min, worst_jump, seam_error = math.inf, 0., 0.
    hulls = [list(r.children) for r in rigs]
    start, previous, refs, fronts, tips = [], [], [], [], []
    max_step = np.zeros(len(rigs))
    for k in range(FRAMES+1):
        scene.frame_set(k+1)
        deps = bpy.context.evaluated_depsgraph_get()
        cam = scene.camera.evaluated_get(deps)
        matrix = cam.calc_matrix_camera(deps, x=w, y=h) @ cam.matrix_world.inverted()
        view = np.array(matrix, dtype=np.float32)
        directions, centers, snouts, bounds = [], [], [], []
        for i, rig in enumerate(rigs):
            live = rig.evaluated_get(deps)
            direction = live.matrix_world.to_3x3() @ Vector((0., 1., 0.))
            directions.append(tuple(direction.normalized()))
            centers.append(tuple(live.matrix_world.translation))
            snouts.append(tuple(live.matrix_world @ live.pose.bones["Head"].tail))
            verts = []
            for obj in hulls[i]:
                skinned = obj.evaluated_get(deps)
                data = skinned.data.vertices
                coords = np.empty((len(data), 3), dtype=np.float32)
                data.foreach_get("co", coords.reshape(-1))
                wm = np.array(skinned.matrix_world, dtype=np.float32)
                verts.append(coords@wm[:3, :3].T+wm[:3, 3])
            world = np.concatenate(verts)
            z_min = min(z_min, float(world[:, 2].min()))
            z_max = max(z_max, float(world[:, 2].max()))
            clip = world@view[:, :3].T+view[:, 3]
            if float(clip[:, 3].min()) <= 0.:
                raise RuntimeError("Geometry behind the camera")
            image = clip[:, :2]/clip[:, 3:]*[w*.5, h*.5]
            t_min = min(t_min, float(np.min([w*.5, h*.5]-np.abs(image))))
            dots = image.astype(np.float32)@axes
            bounds.append((dots.min(axis=0), dots.max(axis=0)))
            if k == 0:
                start.append(image)
                previous.append(image)
            else:
                step = float(np.sqrt(((image-previous[i])**2).sum(axis=1)).max())
                max_step[i] = max(max_step[i], step)
                previous[i] = image
            if k == FRAMES:
                seam_error = max(seam_error, float(np.abs(image-start[i]).max()))
                worst_jump = max(worst_jump, step)
        refs.append(centers)
        fronts.append(directions)
        tips.append(snouts)
        for j, (lo, hi) in enumerate(bounds):
            for other_lo, other_hi in bounds[:j]:
                gap = max(float((other_lo-hi).max()), float((lo-other_hi).max()))
                d_min = min(d_min, gap)

    centers = np.array(refs[:-1])
    snouts = np.array(tips[:-1])
    facing = np.array(fronts[:-1])
    def velocity(a):
        return (np.roll(a, -1, axis=0)-np.roll(a, 1, axis=0))*(FPS*.5)

    speed = np.linalg.norm(velocity(centers), axis=2)
    align = (facing*velocity(centers)).sum(axis=2)/speed
    forward = (facing*velocity(snouts)).sum(axis=2)
    turn = np.rad2deg(np.arccos(np.clip((facing*np.roll(facing, 1, axis=0)).sum(axis=2), -1, 1)))
    values = {
        "frames": FRAMES,
        "fish_count": len(rigs),
        "nearest_border_px": round(t_min, 4),
        "minimum_projected_gap_px": round(d_min, 4),
        "min_forward_alignment": round(float(align.min()), 8),
        "min_snout_forward_speed": round(float(forward.min()), 5),
        "max_turn_degrees_per_frame": round(float(turn.max()), 4),
        "max_vertex_step_px": round(float(max_step.max()), 4),
        "loop_closing_step_px": round(worst_jump, 4),
        "first_vs_duplicate_pose_px": round(seam_error, 6),
        "lowest_z": round(z_min, 5),
        "highest_z": round(z_max, 5),
    }
    print("Validated geometry", values, flush=True)
    # The top of the bed (including weed tips and rocks) stays below
    # -1.125, and the lowest trough stays above .146 in world-space Z.
    if (not all(math.isfinite(n) for n in values.values()) or t_min < .018*w or
            d_min < .006*w or align.min() < .998 or forward.min() <= 0. or turn.max() > 4 or
            seam_error > .01 or max_step.max() > .027*w or z_min < -1.12 or z_max > .146):
        raise RuntimeError("The rig failed a visibility, motion, clearance or seam check")
    for key, value in values.items():
        scene["audit_"+key] = value
    scene.frame_set(1)
    return values


def editor_view(scene):
    # In solid shading the top water surface would hide the koi. Start the
    # Layout workspace in camera view, leaving the other workspaces editable.
    scene.eevee.taa_samples = 8
    for screen in bpy.data.screens:
        if not screen.name.startswith("Layout"):
            continue
        for area in screen.areas:
            if area.type != 'VIEW_3D':
                continue
            space = area.spaces.active
            space.camera = scene.camera
            space.region_3d.view_perspective = 'CAMERA'
            space.region_3d.view_camera_zoom = 16
            space.overlay.show_overlays = False
            # Blender resets the rendered preview to solid on save.
            space.shading.type = 'MATERIAL'
            space.shading.use_scene_world = True
            space.shading.use_scene_lights = True


def video_options(scene):
    # Use Blender's own H.264 encoder. No audio tracks or external executables.
    render = scene.render
    render.image_settings.media_type = "VIDEO"
    render.image_settings.file_format = "FFMPEG"
    ffmpeg = render.ffmpeg
    ffmpeg.format = 'MPEG4'
    ffmpeg.codec = 'H264'
    ffmpeg.audio_codec = 'NONE'
    ffmpeg.ffmpeg_preset = 'GOOD'
    ffmpeg.constant_rate_factor = 'CUSTOM'
    ffmpeg.custom_constant_rate_factor = 16
    ffmpeg.gopsize = FPS
    render.use_file_extension = True
    render.filepath = "//frames/koi-loop-"


def main():
    scene, rigs = build_scene()
    validate_scene(scene, rigs)
    editor_view(scene)
    video_options(scene)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    base = "koi-overlay" if OVERLAY else "koi-pond"
    suffix = ".png" if PREVIEW else ".mp4"
    # Build into a fresh directory and publish only the two completed files.
    # Never remove or reuse any user's image sequence or saved model.
    with tempfile.TemporaryDirectory(prefix=".koi-", dir=OUTPUT) as temporary:
        folder = Path(temporary)
        model = folder/(base+".blend")
        bpy.ops.wm.save_as_mainfile(filepath=str(model), compress=True, relative_remap=False)
        if PREVIEW:
            media = folder/(base+suffix)
            scene.frame_set(72)
            scene.render.image_settings.media_type = "IMAGE"
            scene.render.image_settings.file_format = 'PNG'
            scene.render.filepath = str(media)
            bpy.ops.render.render(write_still=True)
        else:
            scene.render.filepath = str(folder/(base+"-"))
            bpy.ops.render.render(animation=True)
            media, = folder.glob("*.mp4")
        if not model.is_file() or not media.is_file() or not media.stat().st_size:
            raise RuntimeError("Incomplete export")
        n = 1
        while True:
            stem = base if n == 1 else f"{base}-{n}"
            result, movie = OUTPUT/(stem+".blend"), OUTPUT/(stem+suffix)
            if not result.exists() and not movie.exists():
                break
            n += 1
        model.rename(result)
        media.rename(movie)
        print("Saved", result, movie, flush=True)


if __name__ == "__main__":
    main()
