# Makes js/view-mesh.js: a footballer's body with his kit, boots and hair, for the broadcast view (js/view-figure.js).
#   blender -b -Y --factory-startup --python tools/men.py -- <human_base_meshes_bundle.blend> [js/view-mesh.js]
# The body is Blender Studio's "Human Base Meshes" (CC0): https://www.blender.org/download/demo-files/
# Lengths in metres of that body (1.69 m tall, facing -y, his left at +x) unless it says otherwise.
import base64
import json
import math
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

args = sys.argv[sys.argv.index('--') + 1:]
SOURCE, OUT = args[0], args[1] if len(args) > 1 else 'js/view-mesh.js'
SIZE = 1.83 / 1.69  # a man of the view against the model
PART = {'skin': 0, 'shirt': 1, 'shorts': 2, 'sock': 3, 'boot': 4, 'hair': 5, 'hand': 6}

clamp = lambda v, a=0.0, b=1.0: max(a, min(b, v))
curve = lambda v, xs, ys: float(np.interp(v, xs, ys))

# ---------- joints ----------
TOE_OUT = math.radians(17)
JOINTS = {
    'HC': (0, -.02, .886), 'CH': (0, -.005, 1.362), 'HD': (0, -.054, 1.572),
    'S': (.172, .010, 1.340), 'E': (.294, .003, 1.083), 'W': (.376, -.080, .868),
    'H': (.088, -.012, .886), 'K': (.128, .004, .478), 'A': (.172, .056, .060),
}
ax, ay, az = JOINTS['A']
JOINTS['T'] = (ax + math.sin(TOE_OUT) * .157, ay - math.cos(TOE_OUT) * .157, az - .032)
joint = lambda k, side=1: Vector((JOINTS[k][0] * side, JOINTS[k][1], JOINTS[k][2]))
side_of = lambda c: 1 if c.x > 0 else -1


def along(p, a, b):
    """how far p is along a -> b (0..1), the nearest point of the line, and from there to p"""
    d = b - a
    length = d.length
    d = d / length
    t = (p - a).dot(d)
    m = a + d * t
    return t / length, m, p - m


# ---------- the body, held by its bones ----------
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
with bpy.data.libraries.load(SOURCE, link=False) as (found, wanted):
    wanted.objects = ['GEO-body_male_realistic']
body = wanted.objects[0]
body.parent = None
body.location, body.rotation_euler, body.scale = (0, 0, 0), (0, 0, 0), (1, 1, 1)
for m in list(body.modifiers):
    body.modifiers.remove(m)
scene.collection.objects.link(body)
bpy.context.view_layer.update()

rig = bpy.data.objects.new('rig', bpy.data.armatures.new('rig'))
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
BONES = []


def bone(name, a, b):
    e = rig.data.edit_bones.new(name)
    e.head, e.tail = a, b
    BONES.append(name)


bone('hips', joint('HC'), Vector((0, -.03, 1.02)))
bone('waist', Vector((0, -.03, 1.02)), Vector((0, -.025, 1.19)))
bone('chest', Vector((0, -.025, 1.19)), joint('CH'))
bone('neck', joint('CH'), Vector((0, -.04, 1.47)))
bone('head', Vector((0, -.04, 1.47)), Vector((0, -.054, 1.684)))
for s, n in ((1, 'L'), (-1, 'R')):
    bone('uarm' + n, joint('S', s), joint('E', s))
    bone('fore' + n, joint('E', s), joint('W', s))
    bone('hand' + n, joint('W', s), Vector((.398 * s, -.118, .79)))
    bone('thigh' + n, joint('H', s), joint('K', s))
    bone('shin' + n, joint('K', s), joint('A', s))
    bone('foot' + n, joint('A', s), joint('T', s))
bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.object.select_all(action='DESELECT')
body.select_set(True)
rig.select_set(True)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.parent_set(type='ARMATURE_AUTO')
GROUP = {g.index: g.name for g in body.vertex_groups}
HELD = [{GROUP[g.group]: g.weight for g in v.groups} for v in body.data.vertices]

# ---------- as lean as a footballer ----------
spine = lambda z: curve(z, [.80, .90, 1.0, 1.1, 1.2, 1.3, 1.4], [-.012, -.013, -.030, -.020, -.020, -.004, .0])
FLAT = {'hips': (.93, .86), 'waist': (.88, .80), 'chest': (.92, .83), 'neck': (.86, .86)}  # width, depth
ROUND = {'uarm': .80, 'fore': .86, 'hand': .86, 'thigh': .93, 'shin': .95}
LIMB = {'uarm': 'SE', 'fore': 'EW', 'thigh': 'HK', 'shin': 'KA'}


def leaner(c, name):
    if name == 'head':
        chin = Vector((0, -.045, 1.455))
        return chin + (c - chin) * .935
    if name in FLAT:
        w, d = FLAT[name]
        y = -.03 if name == 'neck' else spine(c.z)
        return Vector((c.x * w, y + (c.y - y) * d, c.z))
    limb, s = name[:-1], 1 if name[-1] == 'L' else -1
    if limb == 'foot':
        return c.copy()
    m = joint('W', s) if limb == 'hand' else along(c, joint(LIMB[limb][0], s), joint(LIMB[limb][1], s))[1]
    return m + (c - m) * ROUND[limb]


for v in body.data.vertices:
    by = [(n, w) for n, w in HELD[v.index].items() if w > .001]
    total = sum(w for _, w in by) or 1
    v.co = sum((leaner(v.co, n) * (w / total) for n, w in by), Vector())
body.data.update()


# ---------- cutting pieces out of him ----------
def piece(name):
    o = body.copy()
    o.data = body.data.copy()
    o.name, o.parent = name, None
    for m in list(o.modifiers):
        o.modifiers.remove(m)
    scene.collection.objects.link(o)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.normal_update()
    return o, bm


def cut(bm, co, no, faces=None):
    """off with what is on the side the normal points to"""
    if faces is None:
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    else:
        geom = list({v for f in faces for v in f.verts}) + list({e for f in faces for e in f.edges}) + faces
    bmesh.ops.bisect_plane(bm, geom=geom, plane_co=co, plane_no=no, clear_outer=True)


def keep(bm, test):
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not test(v.co)], context='VERTS')


def move(bm, to):
    for v, c in [(v, to(v)) for v in bm.verts]:
        v.co = c


def smooth(bm, times, k=.5):
    for _ in range(times):
        def to(v):
            near = [e.other_vert(v) for e in v.link_edges if e.is_boundary or not v.is_boundary]
            return v.co.lerp(sum((w.co for w in near), Vector()) / len(near), k) if near else v.co.copy()
        move(bm, to)


def done(bm, o):
    bm.normal_update()
    bm.to_mesh(o.data)
    bm.free()
    o.data.update()
    return o


UP, DOWN = Vector((0, 0, 1)), Vector((0, 0, -1))

# ---------- shirt ----------
SLEEVE, HEM = .80, .795
# by height, for a man of 1.83 m: half its width, its depth in front of the spine and behind it
SHIRT = [(.82, .192, .132, .130), (.90, .186, .130, .128), (1.00, .172, .122, .112), (1.10, .166, .122, .106),
         (1.20, .171, .130, .112), (1.30, .176, .132, .120), (1.40, .176, .118, .118), (1.50, .170, .10, .11)]


def shirt_at(x, y, z):
    wide, front, back = (curve(z * SIZE, [q[0] for q in SHIRT], [q[j] for q in SHIRT]) / SIZE for j in (1, 2, 3))
    r = math.hypot(x, y) or 1e-6
    return 1 / ((abs(x / r) / wide) ** 2.35 + (abs(y / r) / (front if y < 0 else back)) ** 2.35) ** (1 / 2.35)


shirt, bm = piece('shirt')
cut(bm, Vector((0, -.04, 1.412)), Vector((0, -.32, 1)).normalized())
for s in (1, -1):
    a, b = joint('S', s), joint('E', s)
    d, length = (b - a).normalized(), (b - a).length
    beyond = lambda c: (c - a).dot(d) > length * SLEEVE + .03 and ((c - a - d * (c - a).dot(d)).length < .10 or c.x * s > .27)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.x * s > .16 and beyond(v.co)], context='VERTS')
    middle = [(f, f.calc_center_median()) for f in bm.faces]
    cut(bm, a + d * length * SLEEVE, d, [f for f, c in middle if c.x * s > .20 and c.z > 1.05 and along(c, a, b)[2].length < .10])
cut(bm, Vector((0, 0, HEM)), DOWN)
bm.normal_update()


def hang(v):
    c, s = v.co, side_of(v.co)
    t, m, r = along(c, joint('S', s), joint('E', s))
    sleeve = clamp((abs(c.x) - .185) / .04) if t > .12 else 0
    n = c + v.normal * .009
    if c.z < 1.29:
        y = c.y - spine(c.z)
        far = math.hypot(c.x, y) or 1e-6
        k = shirt_at(c.x, y, c.z) / far
        n = n.lerp(Vector((c.x * k, spine(c.z) + y * k, c.z)), min(1, (1.29 - c.z) / .07) * (1 - sleeve))
    if sleeve:
        n = n.lerp(m + r / (r.length or 1e-6) * (max(r.length, .044) * 1.04 + .008 + .012 * t), sleeve * min(1, t / .25))
    return n


move(bm, hang)
smooth(bm, 5)
done(bm, shirt)

# ---------- shorts ----------
LEG = .74
shorts, bm = piece('shorts')
keep(bm, lambda c: abs(c.x) < .30 and c.z < 1.02 and not (abs(c.x) > .24 and c.z > .7))
cut(bm, Vector((0, 0, .895)), UP)
for s in (1, -1):
    a, b = joint('H', s), joint('K', s)
    d, length = (b - a).normalized(), (b - a).length
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.x * s > 0 and (v.co - a).dot(d) > length * LEG + .03], context='VERTS')
    middle = [(f, f.calc_center_median()) for f in bm.faces]
    cut(bm, a + d * length * LEG, (d + DOWN * .6).normalized(), [f for f, c in middle if c.x * s > 0 and c.z < .80])
bm.normal_update()


def loose(v):
    c, s = v.co, side_of(v.co)
    t, m, r = along(c, joint('H', s), joint('K', s))
    n = c + v.normal * (.015 - .013 * clamp((c.z - .80) / .05))
    n = n.lerp(m + r / (r.length or 1e-6) * (max(r.length, .078) + .012 + .012 * t), clamp((t - .10) / .25))
    if abs(c.x) < .07 and c.z < .84:
        n.z -= .022 * (1 - abs(c.x) / .07) * min(1, (.84 - c.z) / .05)
    return n


move(bm, loose)
smooth(bm, 6)
done(bm, shorts)

# ---------- socks, bare legs, bare arms, hands, head ----------
socks, bm = piece('socks')
keep(bm, lambda c: c.z < .5 and abs(c.x) < .32)
cut(bm, Vector((0, 0, .405)), UP)
cut(bm, Vector((0, 0, .050)), DOWN)
bm.normal_update()
move(bm, lambda v: v.co + v.normal * (.007 - .013 * clamp((.108 - v.co.z) / .03) + .004 * clamp((v.co.z - .365) / .02)))
smooth(bm, 3)
done(bm, socks)

legs, bm = piece('legs')
keep(bm, lambda c: c.z < .80 and abs(c.x) < .30)
cut(bm, Vector((0, 0, .622)), UP)
cut(bm, Vector((0, 0, .385)), DOWN)
smooth(bm, 2, .4)
done(bm, legs)

down_arm = lambda c: along(c, joint('S', side_of(c)), joint('E', side_of(c)))[0]
down_fore = lambda c: along(c, joint('E', side_of(c)), joint('W', side_of(c)))[0]
arms, bm = piece('arms')
keep(bm, lambda c: abs(c.x) > .2 and down_arm(c) > .42 and down_fore(c) < 1)
smooth(bm, 1, .4)
done(bm, arms)

hands, bm = piece('hands')
keep(bm, lambda c: abs(c.x) > .3 and down_fore(c) > .90)
KNUCKLES, CURL = .070, .040  # from there on the fingers go round a circle that big: a fist half closed
for s in (1, -1):
    mine = [v for v in bm.verts if v.co.x * s > 0]
    wrist = joint('W', s)
    points = np.array([v.co[:] for v in mine])
    axes = np.linalg.svd(points - points.mean(0))[2]
    out_, palm = Vector(axes[0]), Vector(axes[2])
    out_ = out_ if out_.z < 0 else -out_
    palm = palm if palm.x * s < 0 else -palm
    side = out_.cross(palm)
    for v in mine:
        d = v.co - wrist
        far = d.dot(out_)
        if far <= KNUCKLES:
            continue
        a = min(2.3, (far - KNUCKLES) / CURL)
        c = wrist + out_ * (KNUCKLES + CURL * math.sin(a)) + palm * (CURL * (1 - math.cos(a)))
        v.co = c + (palm * math.cos(a) - out_ * math.sin(a)) * d.dot(palm) * .9 + side * d.dot(side) * .82
smooth(bm, 2, .4)
done(bm, hands)

head, bm = piece('head')
cut(bm, Vector((0, -.04, 1.36)), Vector((0, .30, -1)).normalized())
keep(bm, lambda c: abs(c.x) < .13)
done(bm, head)

# ---------- boots: rings from heel to toe ----------
# along the foot from the ankle, half the width, how far the sole is off the ground, how high the upper goes
BOOT = [(-.066, .020, .030, .050), (-.060, .031, .012, .066), (-.035, .036, .010, .078), (.0, .037, .010, .092), (.035, .038, .012, .080),
        (.075, .043, .010, .062), (.115, .047, .010, .050), (.150, .043, .012, .042), (.176, .030, .016, .034), (.188, .014, .020, .028)]
GROUND, ROUND_IN = -.014, 12


def boot(s):
    bm = bmesh.new()
    ahead = Vector((math.sin(TOE_OUT) * s, -math.cos(TOE_OUT), 0))
    across = Vector((ahead.y, -ahead.x, 0))
    ankle = joint('A', s)
    rings = []
    for u, w, sole, top in BOOT:
        ring = []
        for i in range(ROUND_IN):
            c, z = math.cos(2 * math.pi * i / ROUND_IN), math.sin(2 * math.pi * i / ROUND_IN)
            x = math.copysign(abs(c) ** .8, c)
            z = math.copysign(abs(z) ** (.45 if z < 0 else .9), z)
            low = sole + GROUND
            height = (low + top) / 2 + (top - low) / 2 * z - ankle.z
            ring.append(bm.verts.new(ankle + ahead * u + across * (w * x + .006 * max(0, u) / .18) + UP * height))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for i in range(ROUND_IN):
            j = (i + 1) % ROUND_IN
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    mesh = bpy.data.meshes.new('boot')
    bm.to_mesh(mesh)
    bm.free()
    o = bpy.data.objects.new('boot', mesh)
    scene.collection.objects.link(o)
    return o


# ---------- hair ----------
CROWN, HALF = Vector((0, -.0534, 1.5644)), .1085
# how low it comes, by the angle away from the face (degrees: share of half the head's height, up is +); how far it stands off
HAIR = {
    'short': (.016, [(0, .70), (35, .62), (52, .34), (72, .22), (84, -.06), (100, -.1), (130, -.48), (180, -.62)]),
    'mop': (.024, [(0, .40), (35, .34), (62, .10), (80, -.16), (100, -.26), (130, -.56), (180, -.72)]),
    'fade': (.018, [(0, .74), (35, .68), (55, .50), (80, .36), (100, .28), (130, .14), (180, .04)]),
    'curly': (.030, [(0, .64), (35, .56), (55, .32), (78, .04), (100, -.08), (130, -.44), (180, -.6)]),
    'afro': (.055, [(0, .60), (35, .50), (55, .26), (78, -.02), (100, -.16), (130, -.5), (180, -.66)]),
    'long': (.022, [(0, .68), (35, .58), (55, .30), (78, -.24), (100, -.55), (130, -.9), (180, -1.0)]),
    'buzz': (.005, [(0, .72), (35, .64), (55, .40), (72, .28), (84, 0), (100, -.06), (130, -.45), (180, -.6)]),
    'bun': (.010, [(0, .74), (35, .64), (55, .40), (80, .06), (100, -.05), (130, -.4), (180, -.55)]),
}


def hair(name):
    puff, line = HAIR[name]
    o, bm = piece('hair_' + name)
    from_face = lambda c: abs(math.degrees(math.atan2(c.x - CROWN.x, CROWN.y - c.y)))
    above = lambda c: (c.z - CROWN.z) / HALF - curve(from_face(c), [p[0] for p in line], [p[1] for p in line])
    ear = lambda c: abs(c.x) > .071 and -.05 < c.y < 0 and c.z < 1.592
    keep(bm, lambda c: c.z > 1.42 and above(c) > -.03 and not ear(c))
    bm.normal_update()

    def grown(v):
        d = v.co - CROWN
        k = clamp(above(v.co) / .28 + .12)
        p = puff * (.30 + max(0, d.z / HALF) ** 1.5) * k ** .6
        q = d.normalized()
        if name in ('curly', 'afro'):
            p += puff * .385 * k * (math.sin(q.x * 17) * math.sin(q.y * 16 + 1) + math.sin(q.z * 18 + 2) * math.sin(q.x * 13 + 1))
        if name == 'mop':
            p += .010 * k * max(0, -d.y / .1) * (.6 + .4 * math.sin(d.x * 90))
        return v.co + (v.normal * .4 + q * .6).normalized() * (p + .002)

    move(bm, grown)
    if name == 'long':
        def falls(v):
            c = v.co
            k = clamp((from_face(c) - 72) / 30) * clamp((CROWN.z - c.z) / HALF / .9)
            return Vector((c.x * (1 + .10 * k), c.y + .028 * k, c.z - .13 * k))
        move(bm, falls)
    if name not in ('curly', 'afro'):
        smooth(bm, 3, .4)
    if name == 'bun':
        bmesh.ops.create_icosphere(bm, subdivisions=2, radius=.036, matrix=Matrix.Translation((0, .062, 1.648)))
    return done(bm, o)


# ---------- fewer triangles, with the normals of the smooth shape ----------
PIECES = [(shirt, 'shirt', 1100), (shorts, 'shorts', 700), (socks, 'sock', 420), (legs, 'skin', 300), (arms, 'skin', 340),
          (hands, 'hand', 420), (head, 'skin', 1100), (boot(1), 'boot', 0), (boot(-1), 'boot', 0)]
PIECES += [(hair(n), 'hair', 800 if n in ('curly', 'afro') else 460) for n in HAIR]
SETTLE = {'shirt': 5, 'shorts': 3, 'skin': 2, 'sock': 2}  # times the hold of the bones is evened out over a piece
faces = [f.vertices[:] for f in body.data.polygons]
points = [v.co.copy() for v in body.data.vertices]
skin = BVHTree.FromPolygons(points, faces)


def held_by(c, what):
    n = 'L' if c.x > 0 else 'R'
    if what == 'hair':
        w = {'head': 1}
    elif what == 'boot':
        w = {'foot' + n: 1} if c.z < .085 else {'foot' + n: .5, 'shin' + n: .5}
    elif what == 'sock':
        f = clamp((.115 - c.z) / .05) * .7
        w = {'shin' + n: 1 - f, 'foot' + n: f, 'thigh' + n: clamp((c.z - .40) / .06) * .3}
    elif what == 'shorts':
        k = clamp((along(c, joint('H', side_of(c)), joint('K', side_of(c)))[0] + .05) / .50)
        k = k * k * (3 - 2 * k)
        between = clamp(1 - abs(c.x) / .05)
        t = k * (1 - between)
        lean_ = clamp(.5 + c.x * 10) if between else (1 if n == 'L' else 0)
        w = {'hips': 1 - t, 'thighL': t * lean_, 'thighR': t * (1 - lean_)}
    elif what == 'skin' and c.z > 1.44:
        k = (c.z - 1.44) / .035
        w = {'head': min(1, k + .25), 'neck': max(0, .75 - k)}
    else:
        w = {}
        near, _, f, _ = skin.find_nearest(c)
        for i in faces[f]:
            k = 1 / ((points[i] - near).length + .002)
            for name, x in HELD[i].items():
                w[name] = w.get(name, 0) + x * k
    if what == 'shirt':
        total = sum(w.values())
        w = {name: x / total for name, x in w.items()}
        for s in 'LR':
            t = w.pop('thigh' + s, 0)
            k = .22 + .25 * clamp((.90 - c.z) / .08)
            w['hips'] = w.get('hips', 0) + t * (1 - k)
            w['thigh' + s] = t * k
            w['uarm' + s] = w.get('uarm' + s, 0) + w.pop('fore' + s, 0) + w.pop('hand' + s, 0)
            if c.z < 1.27 and abs(c.x) < .186 + (1.15 - c.z) * .2:  # the side of the chest stays with the chest
                t = w['uarm' + s]
                k = clamp((c.z - 1.15) / .12) * .7
                w['uarm' + s] = t * k
                w['chest'] = w.get('chest', 0) + t * (1 - k)
    row = np.array([w.get(b, 0) for b in BONES], float)
    return row / row.sum()


def rim(mesh, what):
    """points along the edges that are trimmed in another colour"""
    trimmed = {'shirt': lambda z: z >= .86, 'shorts': lambda z: z <= .72, 'sock': lambda z: z >= .25}.get(what)
    if not trimmed:
        return None
    bm = bmesh.new()
    bm.from_mesh(mesh)
    ends = [(e.verts[0].co.copy(), e.verts[1].co.copy()) for e in bm.edges if e.is_boundary and trimmed((e.verts[0].co.z + e.verts[1].co.z) / 2)]
    bm.free()
    tree = KDTree(len(ends) * 7)
    for i, (a, b) in enumerate(ends):
        for q in range(7):
            tree.insert(a.lerp(b, q / 6), i * 7 + q)
    tree.balance()
    return tree


made = {k: [] for k in ('pos', 'nor', 'part', 'edge', 'bi', 'bw', 'idx')}
ranges = {}
for o, what, most in PIECES:
    fine = o.data
    fine.calc_loop_triangles()
    count = len(fine.loop_triangles)
    normals = [v.normal.copy() for v in fine.vertices]
    corners = [p.vertices[:] for p in fine.polygons]
    surface = BVHTree.FromPolygons([v.co for v in fine.vertices], corners)
    mesh = fine.copy()
    if most and count > most:
        o.data = mesh
        m = o.modifiers.new('fewer', 'DECIMATE')
        m.ratio, m.use_symmetry, m.symmetry_axis, m.use_collapse_triangulate = most / count, True, 'X', True
        mesh = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    mesh.calc_loop_triangles()
    hold = np.array([held_by(v.co, what) for v in mesh.vertices])
    near = [set() for _ in mesh.vertices]
    for e in mesh.edges:
        a, b = e.vertices
        near[a].add(b)
        near[b].add(a)
    for _ in range(SETTLE.get(what, 0)):
        hold = np.array([hold[i] * .5 + hold[list(q)].mean(0) * .5 for i, q in enumerate(near)])
    edges = rim(mesh, what)
    first, base = len(made['idx']) * 3, len(made['pos'])
    for v in mesh.vertices:
        on = corners[surface.find_nearest(v.co)[2]]
        by = sorted(((fine.vertices[k].co - v.co).length, k) for k in on)[:3]
        made['pos'].append(v.co[:])
        made['nor'].append(sum((normals[k] / (d + 1e-4) for d, k in by), Vector()).normalized()[:])
        made['part'].append(PART[what])
        made['edge'].append(min(1, edges.find(v.co)[2] / .06) if edges else 1)
        best = np.argsort(-hold[v.index], kind='stable')[:4]
        made['bi'].append(best.tolist())
        made['bw'].append((hold[v.index][best] / hold[v.index][best].sum()).tolist())
    made['idx'] += [[base + k for k in t.vertices] for t in mesh.loop_triangles]
    r = ranges.setdefault(o.name if what == 'hair' else 'body', [first, 0])
    r[1] += len(mesh.loop_triangles) * 3

# ---------- how open to the sky each point is: folds and armpits are darker ----------
P, N, I = np.array(made['pos']), np.array(made['nor']), np.array(made['idx'])
solid = BVHTree.FromPolygons([Vector(p) for p in P], [tuple(map(int, t)) for t in I if made['part'][t[0]] != PART['hair']])
rays = np.random.default_rng(1).normal(size=(72, 3))
rays = [Vector(d / np.linalg.norm(d)) for d in rays]
opened = []
for p, n in zip(P, N):
    n = Vector(n)
    seen = hidden = 0
    for d in rays:
        k = d.dot(n)
        if k <= .05:
            continue
        seen += k
        hit = solid.ray_cast(Vector(p) + n * .012, d, .35)
        if hit[0] is not None:
            hidden += k * (1 - hit[3] / .35)
    opened.append(1 - hidden / seen if seen else 1)

packed = lambda values, kind, scale=1: base64.b64encode(np.asarray(np.round(np.array(values) * scale), kind).tobytes()).decode()
mesh = {
    'n': len(P), 'bones': BONES, 'joints': JOINTS, 'toe': TOE_OUT, 'range': ranges,
    'pos': packed(P, '<i2', 15000), 'nor': packed(N, 'i1', 127), 'ao': packed(opened, 'u1', 255), 'part': packed(made['part'], 'u1'),
    'edge': packed(made['edge'], 'u1', 255), 'bi': packed(made['bi'], 'u1'), 'bw': packed(made['bw'], 'u1', 255), 'idx': packed(I, '<u2'),
}
with open(OUT, 'w') as f:
    f.write('// Made by tools/men.py: do not edit. The body is Blender Studio\'s "Human Base Meshes" (CC0).\n')
    f.write('(function (root) {\n  const mesh = ' + json.dumps(mesh, separators=(',', ':')) + ';\n')
    f.write("  if (typeof module !== 'undefined' && module.exports) module.exports = mesh;\n")
    f.write("  else { root.View = root.View || {}; root.View.Mesh = mesh; }\n})(typeof window !== 'undefined' ? window : globalThis);\n")
print('MADE', OUT, len(P), 'points,', len(I), 'triangles; a man', ranges['body'][1] // 3)
