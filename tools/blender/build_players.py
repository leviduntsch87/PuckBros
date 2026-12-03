"""
PuckBros player models, built in Blender.

Run with Blender's Python (either works):
    blender --background --python tools/blender/build_players.py
    python tools/blender/build_players.py          # with `pip install bpy`

Writes assets/models/skater.glb and assets/models/goalie.glb: a rigged, skinned
player in full gear plus a stick, and a few authored clips (Celebrate, Fall,
Butterfly). Gameplay poses (skating, stickhandling, shooting) are driven at
runtime by js/render/rig.js on this same skeleton, because they have to follow
the physics.

Team colours: every kit face carries a colour *slot* in its UV map (u = slot +
0.5). The game turns slots into colours for whichever team is playing, so one
model works for every team. Slots are listed in SLOTS below and in
js/render/players.js.

Modelling is done in the game's frame (x = player's left, y = up, z = forward,
metres) and converted to Blender's frame (x, -z, y) when meshes are created, so
the exported glTF is in the game's frame again.
"""
import bpy, bmesh, math, os, random
from math import sin, cos, pi, exp
from mathutils import Vector, Matrix, Quaternion
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', '..', 'assets', 'models'))

SLOTS = dict(P=0, S=1, T=2, BLACK=3, WHITE=4, PALM=5, GREY=6, DARK=7,
             SHAFT=8, ACCENT=9, BLADE=10, TAPE=11, KNOB=12, EYEW=13, IRIS=14, PAD=15, CAGE=16, GLOVEPALM=17)


def V(x, y, z):
    return Vector((x, y, z))


def B(p):  # game frame -> Blender frame
    return Vector((p[0], -p[2], p[1]))


def Gm(p):  # Blender frame -> game frame
    return Vector((p[0], p[2], -p[1]))


def ss(a, b, x):
    if a == b:
        return 1.0 if x >= b else 0.0
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def gauss(x, w):
    return exp(-(x / w) ** 2)


def se(t, e):  # superellipse helper
    c, s = cos(t), sin(t)
    return math.copysign(abs(c) ** (2 / e), c), math.copysign(abs(s) ** (2 / e), s)


# ------------------------------------------------------------------ geometry

class Geo:
    """Vertex/face soup in the game frame."""

    def __init__(self):
        self.v = []
        self.f = []

    def rings(self, rings, p0=None, p1=None):
        n = len(rings[0])
        base = len(self.v)
        for r in rings:
            self.v += [Vector(p) for p in r]
        for j in range(len(rings) - 1):
            for i in range(n):
                a = base + j * n + i
                b = base + j * n + (i + 1) % n
                self.f.append((a, b, b + n, a + n))
        if p0 is not None:
            k = len(self.v)
            self.v.append(Vector(p0))
            self.f += [(k, base + (i + 1) % n, base + i) for i in range(n)]
        if p1 is not None:
            k = len(self.v)
            self.v.append(Vector(p1))
            last = base + (len(rings) - 1) * n
            self.f += [(k, last + i, last + (i + 1) % n) for i in range(n)]

    def ellipsoid(self, c, r, axes=None, nu=24, nv=14, warp=None):
        ax = axes or (V(1, 0, 0), V(0, 1, 0), V(0, 0, 1))
        c = Vector(c)
        rings = []
        for j in range(1, nv):
            th = pi * j / nv
            ring = []
            for i in range(nu):
                ph = 2 * pi * i / nu
                d = (sin(th) * cos(ph), cos(th), sin(th) * sin(ph))
                p = c + ax[0] * (r[0] * d[0]) + ax[1] * (r[1] * d[1]) + ax[2] * (r[2] * d[2])
                if warp:
                    p = warp(p, d)
                ring.append(p)
            rings.append(ring)
        top = c + ax[1] * r[1]
        bot = c - ax[1] * r[1]
        if warp:
            top, bot = warp(top, (0, 1, 0)), warp(bot, (0, -1, 0))
        self.rings(rings, top, bot)

    def tube(self, pts, side=V(1, 0, 0), n=20, caps=(True, True), e=2.0, capk=4):
        """pts: [(pos, r_side, r_other)], cross-sections perpendicular to the path."""
        m = len(pts)
        P = [Vector(p[0]) for p in pts]
        frames = []
        prev_a = None
        for k in range(m):
            t = (P[min(k + 1, m - 1)] - P[max(k - 1, 0)]).normalized()
            ref = prev_a if prev_a is not None else Vector(side)
            a = (ref - t * ref.dot(t))
            if a.length < 1e-6:
                a = t.orthogonal()
            a.normalize()
            prev_a = a
            b = t.cross(a)
            frames.append((t, a, b))

        def ring(c, a, b, rx, ry):
            out = []
            for i in range(n):
                x, y = se(2 * pi * i / n, e)
                out.append(c + a * (x * rx) + b * (y * ry))
            return out

        rings = []
        p0 = p1 = None
        if caps[0]:
            t, a, b = frames[0]
            rx, ry = pts[0][1], pts[0][2]
            rr = (rx + ry) / 2
            for k in range(1, capk):
                ph = pi / 2 * (capk - k) / capk
                rings.append(ring(P[0] - t * (rr * sin(ph)), a, b, rx * cos(ph), ry * cos(ph)))
            p0 = P[0] - t * rr
        for k in range(m):
            t, a, b = frames[k]
            rings.append(ring(P[k], a, b, pts[k][1], pts[k][2]))
        if caps[1]:
            t, a, b = frames[-1]
            rx, ry = pts[-1][1], pts[-1][2]
            rr = (rx + ry) / 2
            for k in range(1, capk):
                ph = pi / 2 * k / capk
                rings.append(ring(P[-1] + t * (rr * sin(ph)), a, b, rx * cos(ph), ry * cos(ph)))
            p1 = P[-1] + t * rr
        self.rings(rings, p0, p1)

    def loft_y(self, secs, n=32, e=2.4, caps=(True, True)):
        """Horizontal superellipse sections stacked up the y axis: (y, half_w, half_d, zc, xc)."""
        rings = []
        for s in secs:
            y, hw, hd = s[0], s[1], s[2]
            zc = s[3] if len(s) > 3 else 0.0
            xc = s[4] if len(s) > 4 else 0.0
            ring = []
            for i in range(n):
                x, z = se(2 * pi * i / n, e)
                ring.append(V(xc + x * hw, y, zc + z * hd))
            rings.append(ring)
        p0 = V(secs[0][4] if len(secs[0]) > 4 else 0, secs[0][0], secs[0][3] if len(secs[0]) > 3 else 0) if caps[0] else None
        p1 = V(secs[-1][4] if len(secs[-1]) > 4 else 0, secs[-1][0], secs[-1][3] if len(secs[-1]) > 3 else 0) if caps[1] else None
        self.rings(rings, p0, p1)

    def loft_z(self, secs, n=24, e=2.6, caps=(True, True), x0=0.0):
        """Sections stacked along z (skates, blades): (z, half_w, y_bottom, y_top)."""
        rings = []
        for z, hw, yb, yt in secs:
            ring = []
            yc = (yb + yt) / 2
            hh = (yt - yb) / 2
            for i in range(n):
                x, y = se(2 * pi * i / n, e)
                ring.append(V(x0 + x * hw, yc + y * hh, z))
            rings.append(ring)
        f, l = secs[0], secs[-1]
        self.rings(rings, V(x0, (f[2] + f[3]) / 2, f[0]) if caps[0] else None, V(x0, (l[2] + l[3]) / 2, l[0]) if caps[1] else None)


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def obj(name, geo):
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(p) for p in geo.v], [], geo.f)
    me.validate()
    me.update()
    ob = link(bpy.data.objects.new(name, me))
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    return ob


def bake_mods(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    bpy.data.meshes.remove(old)


def remesh(ob, voxel, smooth=0, dec=None, lam=0.5):
    m = ob.modifiers.new('remesh', 'REMESH')
    m.mode = 'VOXEL'
    m.voxel_size = voxel
    m.use_smooth_shade = True
    if smooth:
        s = ob.modifiers.new('smooth', 'LAPLACIANSMOOTH')
        s.iterations = smooth
        s.lambda_factor = lam
        s.use_volume_preserve = True
    if dec:
        d = ob.modifiers.new('dec', 'DECIMATE')
        d.ratio = dec
    bake_mods(ob)


def smooth_shade(ob):
    for p in ob.data.polygons:
        p.use_smooth = True


def solidify(ob, thick, offset=-1):
    m = ob.modifiers.new('sol', 'SOLIDIFY')
    m.thickness = thick
    m.offset = offset
    m.use_even_offset = True
    bake_mods(ob)


def cut(ob, co, no, region=lambda c: True):
    """Slice faces in `region` with a plane (game frame) so colour edges are straight."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    faces = [f for f in bm.faces if region(Gm(f.calc_center_median()))]
    geom = list({v for f in faces for v in f.verts}) + list({e for f in faces for e in f.edges}) + faces
    if geom:
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=B(co), plane_no=B(no), dist=1e-5)
    bm.to_mesh(ob.data)
    bm.free()


# Surface kinds pick the detail texture in the game shader (js/render/players.js).
KIND = dict(jersey=0, breezer=1, sock=2, glove=3, boot=4, hard=5, pad=6, stick=7, plain=8)


def paint(ob, fn, kind=8):
    """Give every face a colour slot: fn(center_game, normal_game) -> slot (int).
    The slot goes in u, the surface kind in v (glTF stores v flipped: v' = 0.5 - kind)."""
    me = ob.data
    uv = me.uv_layers.get('slots') or me.uv_layers.new(name='slots')
    for p in me.polygons:
        s = fn(Gm(p.center), Gm(p.normal))
        for li in p.loop_indices:
            uv.data[li].uv = (s + 0.5, kind + 0.5)


def set_mat(ob, mat):
    ob.data.materials.clear()
    ob.data.materials.append(mat)


def mat(name, rgb=(0.8, 0.8, 0.8), rough=0.7, metal=0.0, alpha=1.0):
    m = bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except Exception:
        pass
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = (*rgb, 1)
        bsdf.inputs['Roughness'].default_value = rough
        bsdf.inputs['Metallic'].default_value = metal
        if alpha < 1:
            bsdf.inputs['Alpha'].default_value = alpha
    if alpha < 1:
        try:
            m.surface_render_method = 'BLENDED'
        except Exception:
            m.blend_method = 'BLEND'
    return m


def join(obs, name):
    obs = [o for o in obs if o]
    base = obs[0]
    with bpy.context.temp_override(active_object=base, selected_editable_objects=obs, selected_objects=obs, object=base):
        bpy.ops.object.join()
    base.name = name
    base.data.name = name
    return base


# ------------------------------------------------------------------ skeleton

def skeleton(goalie=False):
    """Bone layout (game frame). Bind pose: upright, arms in a relaxed A-pose."""
    k = 1.0
    S = {}
    S['root'] = (V(0, 0, 0), V(0, 0.2, 0), None)
    S['hips'] = (V(0, 1.0, 0), V(0, 1.1, 0), 'root')
    S['spine'] = (V(0, 1.1, 0), V(0, 1.26, 0.005), 'hips')
    S['chest'] = (V(0, 1.26, 0.005), V(0, 1.5, 0), 'spine')
    S['neck'] = (V(0, 1.51, -0.005), V(0, 1.62, 0.012), 'chest')
    S['head'] = (V(0, 1.62, 0.012), V(0, 1.82, 0.012), 'neck')
    for s, n in ((1, 'L'), (-1, 'R')):
        sh = V(s * (0.19 if goalie else 0.175), 1.49, -0.01)
        el = V(s * 0.335, 1.245, -0.04)
        wr = V(s * 0.43, 1.03, 0.03)
        S['clavicle_' + n] = (V(s * 0.03, 1.48, 0.01), sh, 'chest')
        S['upperarm_' + n] = (sh, el, 'clavicle_' + n)
        S['forearm_' + n] = (el, wr, 'upperarm_' + n)
        S['hand_' + n] = (wr, wr + (wr - el).normalized() * 0.085, 'forearm_' + n)
        hip = V(s * 0.095, 1.0, 0.0)
        knee = V(s * 0.11, 0.58, 0.015)
        ank = V(s * 0.12, 0.165, -0.01)
        S['thigh_' + n] = (hip, knee, 'hips')
        S['shin_' + n] = (knee, ank, 'thigh_' + n)
        S['foot_' + n] = (ank, V(s * 0.12, 0.07, 0.16), 'shin_' + n)
        if goalie:
            # two bones down the lower pad so it can bend into a curve on the ice;
            # the skate hangs off the end of the chain and follows the pad's toe
            d = ank - knee
            S['pad1_' + n] = (knee + d * 0.38, knee + d * 0.72, 'shin_' + n)
            S['pad2_' + n] = (knee + d * 0.72, knee + d * 1.15, 'pad1_' + n)
            S['foot_' + n] = (ank, V(s * 0.12, 0.07, 0.16), 'pad2_' + n)
    return S


ORDER = ['root', 'hips', 'spine', 'chest', 'neck', 'head',
         'clavicle_L', 'upperarm_L', 'forearm_L', 'hand_L', 'clavicle_R', 'upperarm_R', 'forearm_R', 'hand_R',
         'thigh_L', 'shin_L', 'foot_L', 'thigh_R', 'shin_R', 'foot_R']


def build_armature(name, S, stick_rest):
    ad = bpy.data.armatures.new(name + 'Rig')
    ao = link(bpy.data.objects.new(name, ad))
    bpy.context.view_layer.objects.active = ao
    bpy.ops.object.mode_set(mode='EDIT')
    names = ORDER + [bn for bn in S if bn not in ORDER]
    for bn in names:
        h, t, par = S[bn]
        eb = ad.edit_bones.new(bn)
        eb.head = B(h)
        eb.tail = B(t)
        eb.align_roll(B(V(0, 0, 1)) if abs((t - h).normalized().z) < 0.9 else B(V(0, 1, 0)))
    for bn in names:
        par = S[bn][2]
        if par:
            ad.edit_bones[bn].parent = ad.edit_bones[par]
    # the stick bone: head at the knob, pointing down the shaft
    knob, heel = stick_rest
    eb = ad.edit_bones.new('stick')
    eb.head = B(knob)
    eb.tail = B(knob + (heel - knob).normalized() * 0.3)
    eb.parent = ad.edit_bones['root']
    bpy.ops.object.mode_set(mode='OBJECT')
    return ao


# Skin weights: each bone owns the space around its segment, fading out over a
# short zone at each end so neighbouring bones share the joint smoothly.
BONE_W = {  # r0: radius owned fully, R: radial fall-off, wj: joint blend half-width
    'hips': (0.21, 0.07, 0.06), 'spine': (0.23, 0.07, 0.07), 'chest': (0.26, 0.06, 0.08),
    'neck': (0.08, 0.04, 0.035), 'head': (0.16, 0.05, 0.03),
    'clavicle': (0.11, 0.05, 0.05), 'upperarm': (0.11, 0.05, 0.06), 'forearm': (0.1, 0.05, 0.055),
    'hand': (0.13, 0.06, 0.03), 'thigh': (0.14, 0.06, 0.07), 'shin': (0.11, 0.05, 0.06), 'foot': (0.14, 0.06, 0.03),
}
NO_TAIL_FADE = {'head', 'hand', 'foot'}
NO_HEAD_FADE = {'clavicle'}


def weigh(ob, S, bones, fallback=None, override=None, allow=None):
    segs = []
    for bn in bones:
        h, t, _ = S[bn]
        kind = bn.split('_')[0]
        r0, R, wj = BONE_W[kind]
        L = (t - h).length
        segs.append((bn, h, (t - h).normalized(), L, r0, R, wj, kind not in NO_HEAD_FADE, kind not in NO_TAIL_FADE))
    groups = {bn: ob.vertex_groups.get(bn) or ob.vertex_groups.new(name=bn) for bn in bones}
    for v in ob.data.vertices:
        p = Gm(v.co)
        if override:
            o = override(p)
            if o:
                for bn, w in o.items():
                    groups[bn].add([v.index], w, 'REPLACE')
                continue
        ws = []
        best = None
        for bn, h, d, L, r0, R, wj, fh, ft in segs:
            if allow and not allow(p, bn):
                continue
            a = (p - h).dot(d)
            perp = (p - (h + d * max(0.0, min(L, a)))).length
            m = (ss(-wj, wj, a) if fh else 1.0) * ((1 - ss(L - wj, L + wj, a)) if ft else 1.0)
            w = m * exp(-(max(0.0, perp - r0) / R) ** 2)
            ws.append((w, bn))
            dist = perp + max(0.0, -a, a - L)
            if best is None or dist < best[0]:
                best = (dist, bn)
        ws.sort(reverse=True)
        ws = ws[:4]
        tot = sum(w for w, _ in ws)
        if tot < 1e-5:
            groups[fallback or best[1]].add([v.index], 1.0, 'REPLACE')
            continue
        for w, bn in ws:
            if w / tot > 0.01:
                groups[bn].add([v.index], w / tot, 'REPLACE')


def rigid(ob, bone):
    g = ob.vertex_groups.new(name=bone)
    g.add([v.index for v in ob.data.vertices], 1.0, 'REPLACE')


def pull_to(ob, bone, fn):
    """Move a share fn(p) (0..1) of each vertex's weight onto `bone`."""
    g = ob.vertex_groups.get(bone) or ob.vertex_groups.new(name=bone)
    for v in ob.data.vertices:
        c = fn(Gm(v.co))
        if c <= 0.0:
            continue
        own = 0.0
        for gr in v.groups:
            grp = ob.vertex_groups[gr.group]
            if grp.name == bone:
                own = gr.weight
            else:
                grp.add([v.index], gr.weight * (1 - c), 'REPLACE')
        g.add([v.index], own * (1 - c) + c, 'REPLACE')


def split_pad(ob, n):
    """Hand the lower pad's shin weight down the pad1 -> pad2 chain, blended so the
    pad bends smoothly rather than kinking at the bone joints."""
    sh = ob.vertex_groups['shin_' + n]
    g1 = ob.vertex_groups.new(name='pad1_' + n)
    g2 = ob.vertex_groups.new(name='pad2_' + n)
    for v in ob.data.vertices:
        w = 0.0
        for gr in v.groups:
            if gr.group == sh.index:
                w = gr.weight
        if w <= 0.0:
            continue
        y = Gm(v.co).y
        a = 1 - ss(0.36, 0.48, y)
        c = 1 - ss(0.2, 0.33, y)
        sh.add([v.index], w * (1 - a), 'REPLACE')
        g1.add([v.index], w * (a - c), 'REPLACE')
        g2.add([v.index], w * c, 'REPLACE')


def bind(ob, arm):
    ob.parent = arm
    m = ob.modifiers.new('Armature', 'ARMATURE')
    m.object = arm


# ------------------------------------------------------------------ decals

def decal(name, target, center, out, up, w, h, material, nx=10, ny=8, lift=0.0025):
    """A grid shrink-wrapped onto `target` by ray casts, with 0..1 UVs (game frame args)."""
    dg = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(target, dg)
    out = Vector(out).normalized()
    up = (Vector(up) - out * Vector(up).dot(out)).normalized()
    right = up.cross(out)
    verts, uvs = [], []
    for j in range(ny + 1):
        for i in range(nx + 1):
            u, v = i / nx, j / ny
            o = Vector(center) + right * ((u - 0.5) * w) + up * ((v - 0.5) * h)
            hit = bvh.ray_cast(B(o + out * 0.25), B(-out), 0.6)
            if hit[0] is None:
                p = o
                n = out
            else:
                p, n = Gm(hit[0]), Gm(hit[1])
            verts.append(p + n * lift)
            uvs.append((u, v))
    faces = []
    for j in range(ny):
        for i in range(nx):
            a = j * (nx + 1) + i
            faces.append((a, a + 1, a + nx + 2, a + nx + 1))
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(p) for p in verts], [], faces)
    me.update()
    uv = me.uv_layers.new(name='uv')
    for poly in me.polygons:
        for li in poly.loop_indices:
            uv.data[li].uv = uvs[me.loops[li].vertex_index]
    ob = link(bpy.data.objects.new(name, me))
    set_mat(ob, material)
    smooth_shade(ob)
    return ob


# ------------------------------------------------------------------ parts

def arm_param(p, S, s):
    """(t along the arm 0 shoulder .. 1 wrist, distance to the arm line) for side s."""
    n = 'L' if s > 0 else 'R'
    sh, el = S['upperarm_' + n][0], S['upperarm_' + n][1]
    wr = S['forearm_' + n][1]
    L1, L2 = (el - sh).length, (wr - el).length
    best = None
    for a, b, t0, L in ((sh, el, 0, L1), (el, wr, L1, L2)):
        d = (b - a).normalized()
        k = (p - a).dot(d)
        q = a + d * max(0, min(L, k))
        dist = (p - q).length
        t = (t0 + k) / (L1 + L2)
        if best is None or dist < best[1]:
            best = (t, dist)
    return best


def is_sleeve(p, S):
    s = 1 if p.x > 0 else -1
    t, dist = arm_param(p, S, s)
    sl = dist < 0.125 and (t > 0.14 or (t > 0.0 and abs(p.x) > 0.245))
    return sl, s, t


def jersey(S, goalie=False):
    g = Geo()
    W = 1.18 if goalie else 1.0
    g.loft_y([
        (0.9 if goalie else 0.93, 0.236 * W, 0.174 * W, 0.0),
        (0.97, 0.23 * W, 0.169 * W, 0.0),
        (1.06, 0.207 * W, 0.153 * W, 0.0),
        (1.16, 0.207 * W, 0.152 * W, 0.004),
        (1.26, 0.22 * W, 0.16 * W, 0.01),
        (1.36, 0.236 * W, 0.168 * W, 0.014),
        (1.44, 0.245 * W, 0.164 * W, 0.006),
        (1.5, 0.236 * W, 0.148 * W, 0.0),
        (1.545, 0.19 * W, 0.124 * W, 0.0),
        (1.578, 0.115, 0.094, 0.004),
        (1.6, 0.078, 0.072, 0.006),
    ], n=36, e=2.5)
    for s in (1, -1):
        n = 'L' if s > 0 else 'R'
        sh, el = S['upperarm_' + n][0], S['upperarm_' + n][1]
        wr = S['forearm_' + n][1]
        # shoulder pad bulk under the jersey
        g.ellipsoid(sh + V(-s * 0.015, 0.0, 0.005), (0.125 * W, 0.085 * W, 0.15 * W),
                    axes=(V(cos(0.35), -s * sin(0.35), 0) * s, V(s * sin(0.35), cos(0.35), 0), V(0, 0, 1)))
        up = (el - sh)
        fo = (wr - el)
        R1 = 1.15 if goalie else 1.0
        pts = [(sh + up * 0.0, 0.098 * R1, 0.104 * R1), (sh + up * 0.3, 0.086 * R1, 0.088 * R1), (sh + up * 0.65, 0.079 * R1, 0.08 * R1),
               (el - up.normalized() * 0.01, 0.077 * R1, 0.08 * R1), (el + fo * 0.25, 0.074 * R1, 0.075 * R1),
               (el + fo * 0.6, 0.068 * R1, 0.069 * R1), (wr - fo.normalized() * 0.01, 0.064 * R1, 0.064 * R1)]
        g.tube(pts, side=V(0, 0, 1), n=22)
        # elbow pad cap behind the elbow
        g.ellipsoid(el + V(0, 0, -0.03) + V(s * 0.01, 0, 0), (0.07 * R1, 0.075 * R1, 0.06 * R1))
    ob = obj('jersey', g)
    remesh(ob, 0.012 if not goalie else 0.015, smooth=8, lam=0.6, dec=0.24)
    # straight colour edges: hem stripes, sleeve stripes
    torso = lambda c: c.y < 1.2 and not is_sleeve(c, S)[0]
    hem = (1.0, 1.03, 1.045, 1.075) if not goalie else (0.97, 1.0, 1.015, 1.045)
    for y in hem:
        cut(ob, V(0, y, 0), V(0, 1, 0), torso)
    ARM = (0.28, 0.3, 0.45, 0.48, 0.5, 0.53, 0.8)
    for s in (1, -1):
        n = 'L' if s > 0 else 'R'
        sh, el = S['upperarm_' + n][0], S['upperarm_' + n][1]
        wr = S['forearm_' + n][1]
        L1, L2 = (el - sh).length, (wr - el).length
        for t in ARM:
            d = t * (L1 + L2)
            if d <= L1:
                co, no = sh + (el - sh).normalized() * d, (el - sh).normalized()
            else:
                co, no = el + (wr - el).normalized() * (d - L1), (wr - el).normalized()
            cut(ob, co, no, lambda c, s=s: is_sleeve(c, S)[0] and is_sleeve(c, S)[1] == s)

    # the yoke runs onto the top of the sleeve: a straight edge there too
    for y in (1.41, 1.43):
        cut(ob, V(0, y, 0), V(0, 1, 0), lambda c: c.y > 1.3 and is_sleeve(c, S)[0] and is_sleeve(c, S)[2] < 0.55)
    upper = lambda c: c.y > 1.3 and not is_sleeve(c, S)[0]
    for y in (1.41, 1.43, 1.565, 1.585):
        cut(ob, V(0, y, 0), V(0, 1, 0), upper)
    vfront = lambda c: c.z > 0.03 and c.y > 1.33 and not is_sleeve(c, S)[0]
    for sx in (1, -1):
        for k in (0.0, 0.016):
            cut(ob, V(sx * (0.012 + k), 1.36, 0), V(1, -sx * 0.5, 0).normalized() if sx > 0 else V(1, 0.5, 0).normalized(), vfront)

    def fn(c, nrm):
        sl, s, t = is_sleeve(c, S)
        if sl:
            # upper sleeve continues the torso: yoke on top, trim line, body colour under the arm
            if t < 0.45:
                return SLOTS['S'] if c.y >= 1.43 else SLOTS['T'] if c.y >= 1.41 else SLOTS['P']
            if 0.45 <= t < 0.48 or 0.5 <= t < 0.53:
                return SLOTS['T']
            if 0.48 <= t < 0.5:
                return SLOTS['S']
            if t >= 0.8:
                return SLOTS['S']
            return SLOTS['P']
        if c.y > 1.565:
            return SLOTS['T'] if c.y < 1.585 else SLOTS['S']
        # V-neck with a trim border
        if c.z > 0.03 and c.y > 1.36:
            vx = 0.012 + 0.5 * (c.y - 1.36)
            if abs(c.x) < vx:
                return SLOTS['S']
            if abs(c.x) < vx + 0.016 * 1.12:
                return SLOTS['T']
        if c.y >= 1.43:
            return SLOTS['S']
        if c.y >= 1.41:
            return SLOTS['T']
        if hem[0] <= c.y < hem[1] or hem[2] <= c.y < hem[3]:
            return SLOTS['T']
        if hem[1] <= c.y < hem[2]:
            return SLOTS['S']
        return SLOTS['P']
    paint(ob, fn, KIND['jersey'])
    return ob


def breezers(S, goalie=False):
    g = Geo()
    W = 1.04 if goalie else 0.86
    g.loft_y([(0.9, 0.17 * W, 0.13 * W, 0.0), (0.93, 0.215 * W, 0.16 * W, 0.0), (0.98, 0.222 * W, 0.163 * W, 0.004),
              (1.04, 0.2 * W, 0.148 * W, 0.0), (1.12, 0.185 * W, 0.138 * W, 0.0)], n=32, e=2.6)
    for s in (1, -1):
        n = 'L' if s > 0 else 'R'
        hip, knee = S['thigh_' + n][0], S['thigh_' + n][1]
        d = knee - hip
        o = V(s * 0.012, 0, 0)
        g.tube([(hip + d * 0.05 + o, 0.115 * W, 0.125 * W), (hip + d * 0.4 + o, 0.118 * W, 0.128 * W), (hip + d * 0.7 + o, 0.114 * W, 0.124 * W),
                (hip + d * 0.8 + o, 0.112 * W, 0.12 * W)], side=V(1, 0, 0), n=24, caps=(True, True), capk=3)
    ob = obj('breezers', g)
    remesh(ob, 0.013, smooth=6, lam=0.5, dec=0.3)
    for z in (-0.03, 0.03):
        cut(ob, V(0, 0, z), V(0, 0, 1), lambda c: abs(c.x) > 0.16 and c.y > 0.68)
    cut(ob, V(0, 1.085, 0), V(0, 1, 0))

    def fn(c, nrm):
        if c.y > 1.085:
            return SLOTS['DARK']
        if abs(c.x) > 0.16 and abs(c.z) < 0.03 and nrm.x * c.x > 0.3:
            return SLOTS['T']
        return SLOTS['S']
    paint(ob, fn, KIND['breezer'])
    return ob


def socks(S, goalie=False):
    g = Geo()
    for s in (1, -1):
        n = 'L' if s > 0 else 'R'
        knee, ank = S['shin_' + n][0], S['shin_' + n][1]
        d = ank - knee
        top = knee + (S['thigh_' + n][0] - knee) * 0.22
        g.tube([(top, 0.08, 0.082), (knee, 0.074, 0.076), (knee + d * 0.25, 0.071, 0.074), (knee + d * 0.55, 0.068, 0.07),
                (knee + d * 0.8, 0.063, 0.065), (ank + V(0, 0.1, 0), 0.06, 0.062)], side=V(1, 0, 0), n=22)
        g.ellipsoid(knee + V(0, -0.01, 0.05), (0.058, 0.066, 0.032))  # shin guard knee cap
        g.ellipsoid(knee + d * 0.45 + V(0, 0, 0.04), (0.054, 0.15, 0.035))  # shin guard front
    ob = obj('socks', g)
    remesh(ob, 0.01, smooth=5, lam=0.5, dec=0.35)
    bands = (0.37, 0.39, 0.415, 0.435, 0.46, 0.68)
    for y in bands:
        cut(ob, V(0, y, 0), V(0, 1, 0))

    def fn(c, nrm):
        if bands[0] <= c.y < bands[1] or bands[3] <= c.y < bands[4]:
            return SLOTS['T']
        if bands[1] <= c.y < bands[3]:
            return SLOTS['S']
        if c.y >= bands[5]:
            return SLOTS['S']
        return SLOTS['P']
    paint(ob, fn, KIND['sock'])
    return ob


def skates(S, goalie=False):
    boots, holders, steels = [], [], []
    for s in (1, -1):
        n = 'L' if s > 0 else 'R'
        x0 = S['foot_' + n][0].x
        g = Geo()
        # foot shell (heel to toe) + ankle shaft + toe cap + tendon guard
        g.loft_z([(-0.098, 0.03, 0.085, 0.15), (-0.08, 0.046, 0.083, 0.19), (-0.04, 0.054, 0.082, 0.2), (0.02, 0.053, 0.082, 0.17),
                  (0.08, 0.05, 0.082, 0.14), (0.13, 0.044, 0.083, 0.125), (0.168, 0.032, 0.085, 0.115), (0.185, 0.012, 0.09, 0.105)],
                 n=24, e=2.8, x0=x0)
        g.loft_y([(0.12, 0.054, 0.072, -0.03, x0), (0.2, 0.056, 0.074, -0.026, x0), (0.27, 0.06, 0.078, -0.02, x0),
                  (0.305, 0.064, 0.08, -0.016, x0)], n=24, e=2.6)
        g.ellipsoid(V(x0, 0.115, 0.14), (0.046, 0.032, 0.05))
        g.ellipsoid(V(x0, 0.3, -0.088), (0.034, 0.055, 0.014), axes=(V(1, 0, 0), V(0, cos(0.35), -sin(0.35)), V(0, sin(0.35), cos(0.35))))
        # tongue
        g.ellipsoid(V(x0, 0.285, 0.05), (0.036, 0.055, 0.016), axes=(V(1, 0, 0), V(0, cos(0.35), sin(0.35)), V(0, -sin(0.35), cos(0.35))))
        ob = obj('boot' + n, g)
        remesh(ob, 0.008, smooth=4, lam=0.5, dec=0.4)
        for y in (0.095,):
            cut(ob, V(0, y, 0), V(0, 1, 0))

        def fn(c, nrm, x0=x0):
            lx = c.x - x0
            if c.y < 0.095:
                return SLOTS['DARK']
            # tongue and laces up the front of the boot
            if c.z > 0.01 and nrm.z > 0.25 and c.y > 0.12 and abs(lx) < 0.03:
                if c.y > 0.27:
                    return SLOTS['WHITE']
                return SLOTS['WHITE'] if int((c.y - 0.12) / 0.018) % 2 == 0 else SLOTS['GREY']
            if c.z < -0.06 and c.y > 0.1 and c.y < 0.2 and abs(nrm.x) > 0.5:
                return SLOTS['GREY']
            return SLOTS['BLACK']
        paint(ob, fn, KIND['boot'])
        boots.append(ob)
        # holder
        h = Geo()
        h.loft_z([(-0.112, 0.008, 0.05, 0.075), (-0.1, 0.016, 0.03, 0.09), (-0.07, 0.015, 0.03, 0.09), (-0.04, 0.012, 0.03, 0.06),
                  (0.04, 0.012, 0.03, 0.06), (0.09, 0.015, 0.03, 0.09), (0.15, 0.016, 0.03, 0.09), (0.172, 0.008, 0.05, 0.08)],
                 n=16, e=3.2, x0=x0)
        ho = obj('holder' + n, h)
        paint(ho, lambda c, nrm: SLOTS['WHITE'], KIND['hard'])
        holders.append(ho)
        st = Geo()
        secs = []
        for k in range(13):
            z = lerp(-0.13, 0.175, k / 12)
            rock = 0.5 * (z - 0.02) ** 2
            secs.append((z, 0.0028, rock, rock + 0.034))
        st.loft_z(secs, n=10, e=4, x0=x0)
        so = obj('steel' + n, st)
        smooth_shade(so)
        steels.append(so)
    return boots, holders, steels


def glove_frame(S, n):
    wr = S['hand_' + n][0]
    a = (S['hand_' + n][1] - wr).normalized()
    g = (V(0, 0, 1) - a * a.dot(V(0, 0, 1))).normalized()  # grip axis, thumb side
    s = 1 if n == 'L' else -1
    p = a.cross(g) * s  # palm normal
    return wr, a, g, p


GS = 1.15  # glove size relative to the first pass
GRIP = (0.08, 0.026)  # grip centre from the wrist: along the hand, toward the palm (x GS)


def gloves(S):
    obs = []
    for n in ('L', 'R'):
        wr, a, g, p = glove_frame(S, n)
        G_ = Geo()
        k = GS
        # gauntlet cuff up the forearm
        G_.tube([(wr - a * 0.12 * k, 0.084 * k, 0.09 * k), (wr - a * 0.06 * k, 0.079 * k, 0.084 * k), (wr, 0.07 * k, 0.074 * k),
                 (wr + a * 0.02 * k, 0.064 * k, 0.068 * k)], side=g, n=22, caps=(True, False))
        # padded back of the hand, sitting behind the grip so the fist stays open round the shaft
        gc = wr + (a * GRIP[0] + p * GRIP[1]) * k
        G_.ellipsoid(wr + (a * 0.04 - p * 0.012) * k, (0.056 * k, 0.05 * k, 0.04 * k), axes=(g, a, -p))
        G_.ellipsoid(gc - p * 0.036 * k + a * 0.004 * k, (0.052 * k, 0.04 * k, 0.03 * k), axes=(g, a, -p))
        # padded finger rolls closed round the grip axis (g): the shaft runs through gc
        R = 0.03 * k
        for off in (-0.034, -0.0115, 0.0115):
            pts = []
            for q in range(8):
                ang = -pi * 0.55 + pi * 1.5 * q / 7
                d = -p * cos(ang) + a * sin(ang)
                pts.append((gc + g * off * k + d * R, 0.0165 * k, 0.0175 * k))
            G_.tube(pts, side=g, n=12)
        # thumb wraps the other way and closes over the fingers
        G_.tube([(wr + (a * 0.02 + g * 0.038 + p * 0.0) * k, 0.02 * k, 0.02 * k),
                 (wr + (a * 0.06 + g * 0.044 + p * 0.03) * k, 0.018 * k, 0.018 * k),
                 (gc + (g * 0.036 + p * 0.03 + a * 0.012) * k, 0.016 * k, 0.016 * k)], side=a, n=12)
        ob = obj('glove' + n, G_)
        remesh(ob, 0.0075, smooth=4, lam=0.5, dec=0.4)
        cut(ob, wr - a * 0.095 * k, a)
        cut(ob, wr - a * 0.035 * k, a)

        # black gloves: black shell, slightly lighter padded panels, dark leather palm
        def fn(c, nrm, wr=wr, a=a, p=p, g=g, gc=gc):
            along = (c - wr).dot(a) / k
            side = (c - wr).dot(p) / k
            if along < -0.095:
                return SLOTS['BLACK']
            if along < -0.035:
                return SLOTS['DARK']
            # leather palm and the inside of the fist
            if (nrm.dot(p) > 0.45 and side > -0.005 and along < 0.07) or ((c - gc).length < 0.03 * k and side > 0.0):
                return SLOTS['GLOVEPALM']
            # padded back-hand panel
            if side < -0.035 and along > 0.0 and along < 0.08 and abs((c - wr).dot(g)) < 0.035 * k:
                return SLOTS['DARK']
            return SLOTS['BLACK']
        paint(ob, fn, KIND['glove'])
        obs.append(ob)
    return obs


HC = V(0, 1.712, 0.014)  # head centre
HR = (0.077, 0.108, 0.094)


def face_warp(p, d):
    """Sculpt a face onto the head ellipsoid (positions relative to HC)."""
    q = p - HC
    x, y, z = q
    front = ss(0.2, 0.7, d[2])
    # jaw narrows and the chin comes forward
    if y < 0:
        k = ss(0.0, -0.1, y)
        x *= 1 - 0.22 * k
        z = z * (1 - 0.1 * k) + 0.012 * k * front
    # fuller back of skull
    if d[2] < 0:
        z *= 1 + 0.06 * (-d[2])
    # nose: bridge to tip
    amp = 0.0
    if -0.04 < y < 0.02:
        amp = lerp(0.024, 0.005, (y + 0.03) / 0.05) if y > -0.03 else lerp(0.0, 0.024, (y + 0.04) / 0.01)
    wx = 0.009 if y > -0.02 else 0.013
    z += amp * gauss(x, wx) * front
    # brow ridge, eye sockets, cheekbones, lips, chin
    z += 0.006 * gauss(y - 0.028, 0.01) * ss(0.06, 0.03, abs(x)) * front
    for sx in (-1, 1):
        z -= 0.01 * gauss(x - sx * 0.032, 0.014) * gauss(y - 0.012, 0.012) * front
        z += 0.004 * gauss(x - sx * 0.046, 0.016) * gauss(y + 0.012, 0.016) * front
    z += 0.004 * gauss(y + 0.058, 0.008) * gauss(x, 0.02) * front
    z -= 0.002 * gauss(y + 0.066, 0.003) * gauss(x, 0.02) * front
    z += 0.007 * gauss(y + 0.092, 0.014) * gauss(x, 0.024) * front
    return HC + V(x, y, z)


def head(S):
    g = Geo()
    g.ellipsoid(HC, HR, nu=40, nv=28, warp=face_warp)
    for s in (1, -1):  # ears
        g.ellipsoid(HC + V(s * 0.076, 0.002, -0.008), (0.011, 0.03, 0.02))
    g.tube([(V(0, 1.49, -0.012), 0.06, 0.064), (V(0, 1.58, -0.005), 0.058, 0.06), (V(0, 1.66, 0.0), 0.056, 0.056)], side=V(1, 0, 0), n=20)
    ob = obj('head', g)
    smooth_shade(ob)

    def fn(c, nrm):
        q = c - HC
        if -0.068 < q.y < -0.05 and abs(q.x) < 0.02 and q.z > 0.07:
            return SLOTS['GREY']  # lips (tinted skin in the game)
        return SLOTS['P']
    paint(ob, fn)
    eyes = Geo()
    for s in (1, -1):
        e = HC + V(s * 0.032, 0.012, 0.061)
        eyes.ellipsoid(e, (0.0115, 0.0115, 0.0115), nu=14, nv=10)
    eo = obj('eyes', eyes)
    smooth_shade(eo)
    paint(eo, lambda c, nrm: SLOTS['IRIS'] if nrm.z > 0.9 else SLOTS['EYEW'])
    # brows and short hair showing under the helmet
    hair = Geo()
    for s in (1, -1):
        hair.ellipsoid(HC + V(s * 0.032, 0.033, 0.082), (0.017, 0.004, 0.006),
                       axes=(V(1, s * 0.15, 0).normalized(), V(-s * 0.15, 1, 0).normalized(), V(0, 0, 1)), nu=10, nv=6)

    def hairwarp(p, d):
        q = face_warp(p, d)
        return HC + (q - HC) * 1.035
    hg = Geo()
    hg.ellipsoid(HC, HR, nu=40, nv=28, warp=hairwarp)
    ho = obj('hairshell', hg)
    bm = bmesh.new()
    bm.from_mesh(ho.data)
    kill = []
    for f in bm.faces:
        c = Gm(f.calc_center_median()) - HC
        d = c.normalized()
        if not (d.z < 0.2 + 0.6 * max(0, d.y) and d.y > -0.45 and not (abs(d.x) > 0.75 and d.y < 0.2)):
            kill.append(f)
    bmesh.ops.delete(bm, geom=kill, context='FACES')
    bm.to_mesh(ho.data)
    bm.free()
    bo = obj('brows', hair)
    smooth_shade(ho)
    hr = join([ho, bo], 'hair')
    return ob, eo, hr


def helmet_at(u, th, lift=0.0, C=None, R=(0.106, 0.104, 0.134)):
    C = C or HC + V(0, 0.024, -0.01)
    hx, hz = sin(u), cos(u)
    n = 2.7
    k = 1 / (abs(hx) ** n + abs(hz) ** n) ** (1 / n)
    st, ct = sin(th), cos(th)
    flat = math.copysign(abs(ct) ** 0.85, ct)
    sc = 1 + lift / 0.1
    return V(C.x + R[0] * st * hx * k * sc, C.y + R[1] * flat * sc, C.z + R[2] * st * hz * k * sc)


def th_max(u):
    return pi * (0.565 - 0.14 * cos(u) - 0.02 * cos(2 * u))


def helmet():
    U, Vn = 48, 16
    g = Geo()
    rings = []
    for j in range(1, Vn + 1):
        ring = []
        for i in range(U):
            u = 2 * pi * i / U
            ring.append(helmet_at(u, j / Vn * th_max(u)))
        rings.append(ring)
    g.rings(rings, p0=helmet_at(0, 0))
    ob = obj('helmetShell', g)
    solidify(ob, 0.012, offset=-1)
    smooth_shade(ob)
    parts = Geo()
    # ear guards and a front brim
    for s in (1, -1):
        u = s * pi / 2
        c = helmet_at(u, th_max(u) + 0.04, -0.002)
        parts.ellipsoid(c + V(0, -0.012, 0.01), (0.011, 0.03, 0.036), nu=16, nv=10)
        # side clip that holds the visor
        parts.ellipsoid(helmet_at(s * 1.15, th_max(s * 1.15) - 0.06, 0.012), (0.008, 0.012, 0.012), nu=10, nv=6)
    po = obj('helmetParts', parts)
    smooth_shade(po)
    hel = join([ob, po], 'helmet')
    paint(hel, lambda c, nrm: SLOTS['S'], KIND['hard'])
    # visor: a clear half shield following the helmet's front
    vg = Geo()
    rows = []
    for j in range(7):
        t = j / 6
        row = []
        for i in range(21):
            u = lerp(-1.2, 1.2, i / 20)
            top = helmet_at(u, th_max(u) - 0.03, 0.014)
            y = lerp(top.y, top.y - 0.085, t)
            p = helmet_at(u, pi / 2, 0.018 + 0.01 * t)
            row.append(V(p.x * (1 - 0.06 * t), y, p.z - 0.012 * t))
        rows.append(row)
    for j in range(6):
        for i in range(20):
            a = len(vg.v) if False else None
    vg.v = [p for r in rows for p in r]
    for j in range(6):
        for i in range(20):
            a = j * 21 + i
            vg.f.append((a, a + 1, a + 22, a + 21))
    vo = obj('visor', vg)
    solidify(vo, 0.003, offset=0)
    smooth_shade(vo)
    # chin strap
    sg = Geo()
    for s in (1, -1):
        sg.tube([(V(s * 0.09, 1.705, 0.01), 0.004, 0.009), (V(s * 0.074, 1.64, 0.035), 0.004, 0.009),
                 (V(s * 0.03, 1.606, 0.066), 0.004, 0.009), (V(0, 1.601, 0.072), 0.004, 0.009)], side=V(1, 0, 0), n=8)
    so = obj('strap', sg)
    smooth_shade(so)
    paint(so, lambda c, nrm: SLOTS['DARK'], KIND['breezer'])
    return hel, vo, so


# ------------------------------------------------------------------ goalie gear

def goalie_mask():
    g = Geo()
    C = HC + V(0, 0.005, -0.004)

    def at(u, th):
        hx, hz = sin(u), cos(u)
        n = 2.3
        k = 1 / (abs(hx) ** n + abs(hz) ** n) ** (1 / n)
        st, ct = sin(th), cos(th)
        # long chin: lower half stretches down and forward
        ry = 0.13 if ct > 0 else 0.15
        rz = 0.128 + (0.02 * -ct if ct < 0 else 0)
        return V(C.x + 0.11 * st * hx * k * (1 - 0.2 * max(0, -ct) ** 2), C.y + ry * ct, C.z + rz * st * hz * k + 0.02 * max(0, -ct))
    rings = []
    U, Vn = 56, 26
    for j in range(1, Vn):
        rings.append([at(2 * pi * i / U, pi * j / Vn) for i in range(U)])
    g.rings(rings, at(0, 0), at(0, pi))
    ob = obj('maskShell', g)
    # front opening for the cage: remove a window over the face
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    kill = []
    for f in bm.faces:
        c = Gm(f.calc_center_median()) - C
        d = c.normalized()
        if d.z > 0.72 and -0.08 < c.y < 0.05:
            kill.append(f)
    bmesh.ops.delete(bm, geom=kill, context='FACES')
    bm.to_mesh(ob.data)
    bm.free()
    solidify(ob, 0.01, offset=-1)
    smooth_shade(ob)

    def fn(c, nrm):
        q = c - C
        if abs(q.x) < 0.012 and q.y > 0.04:
            return SLOTS['T']
        if q.y > 0.07 and abs(q.x) < 0.05:
            return SLOTS['S']
        return SLOTS['P']
    paint(ob, fn, KIND['hard'])
    cage = Geo()
    zf = C.z + 0.13
    for y in (-0.06, -0.035, -0.01, 0.015, 0.04):
        pts = [(V(x * 0.1, C.y + y, zf - 0.035 * (x * x) + 0.005), 0.0035, 0.0035) for x in (-1, -0.66, -0.33, 0, 0.33, 0.66, 1)]
        cage.tube(pts, side=V(0, 1, 0), n=6)
    for x in (-0.05, -0.02, 0.02, 0.05):
        cage.tube([(V(x, C.y - 0.085, zf - 0.035 * (x / 0.1) ** 2 + 0.002), 0.0035, 0.0035),
                   (V(x, C.y + 0.06, zf - 0.035 * (x / 0.1) ** 2 + 0.002), 0.0035, 0.0035)], side=V(1, 0, 0), n=6)
    co = obj('cage', cage)
    smooth_shade(co)
    paint(co, lambda c, nrm: SLOTS['CAGE'])
    return ob, co


def goalie_pads(S):
    obs = []
    for s in (1, -1):
        n = 'L' if s > 0 else 'R'
        knee, ank = S['shin_' + n][0], S['shin_' + n][1]
        x0 = (knee.x + ank.x) / 2
        g = Geo()
        # main pad face: a squared-off slab in front of the shin, full width to flat
        # top and bottom ends with only a small bevel on the edges
        g.loft_y([(0.015, 0.128, 0.068, 0.12, x0), (0.03, 0.14, 0.08, 0.12, x0), (0.1, 0.145, 0.085, 0.1, x0),
                  (0.35, 0.145, 0.085, 0.085, x0), (0.6, 0.145, 0.085, 0.085, x0), (0.82, 0.145, 0.08, 0.065, x0),
                  (0.86, 0.14, 0.075, 0.06, x0), (0.875, 0.128, 0.064, 0.06, x0)], n=40, e=9.0)
        # knee block: a flat-faced box on the front, and the outer edge roll
        g.loft_y([(0.47, 0.095, 0.03, 0.17, x0), (0.48, 0.105, 0.04, 0.17, x0), (0.64, 0.105, 0.04, 0.175, x0),
                  (0.65, 0.095, 0.03, 0.175, x0)], n=32, e=8.0)
        g.tube([(V(x0 + s * 0.14, 0.04, 0.12), 0.032, 0.04), (V(x0 + s * 0.145, 0.5, 0.1), 0.034, 0.042),
                (V(x0 + s * 0.14, 0.84, 0.07), 0.032, 0.04)], side=V(0, 0, 1), n=14)
        ob = obj('pad' + n, g)
        remesh(ob, 0.011, smooth=2, lam=0.5, dec=0.3)
        for y in (0.3, 0.33, 0.66, 0.7):
            cut(ob, V(0, y, 0), V(0, 1, 0))

        def fn(c, nrm, x0=x0, s=s):
            if 0.3 <= c.y < 0.33 or 0.66 <= c.y < 0.7:
                return SLOTS['P']
            if c.y > 0.78:
                return SLOTS['S']
            if c.z < 0.0:
                return SLOTS['DARK']
            return SLOTS['PAD']
        paint(ob, fn, KIND['pad'])
        obs.append(ob)
    return obs


def sweep(G, frame, pts, e=8.0, n=24, caps=True):
    """Rounded-rectangle sections along a path, in a glove frame.
    frame(x, y, z) -> point; pts: [(x, y, z, half_x, half_z)] stacked along local y."""
    rings = []
    for x, y, z, hx, hz in pts:
        ring = []
        for i in range(n):
            u, v = se(2 * pi * i / n, e)
            ring.append(frame(x + u * hx, y, z + v * hz))
        rings.append(ring)
    f, l = pts[0], pts[-1]
    G.rings(rings, frame(f[0], f[1], f[2]) if caps else None, frame(l[0], l[1], l[2]) if caps else None)


def sweep_x(G, frame, pts, e=8.0, n=20):
    """Same, stacked along local x: [(x, y, z, half_y, half_z)]."""
    rings = []
    for x, y, z, hy, hz in pts:
        ring = []
        for i in range(n):
            u, v = se(2 * pi * i / n, e)
            ring.append(frame(x, y + u * hy, z + v * hz))
        rings.append(ring)
    f, l = pts[0], pts[-1]
    G.rings(rings, frame(f[0], f[1], f[2]), frame(l[0], l[1], l[2]))


def blocker_trapper(S):
    # ---- trapper (catching glove) on the left hand. Local frame: x toward the thumb,
    # y along the fingers, z out of the palm (the pocket faces the shooter).
    wr, a, g, p = glove_frame(S, 'L')
    fr = lambda x, y, z, wr=wr, a=a, g=g, p=p: wr + g * x + a * y + p * z
    G_ = Geo()
    G_.tube([(wr - a * 0.13, 0.085, 0.085), (wr - a * 0.02, 0.08, 0.08), (wr + a * 0.03, 0.07, 0.07)], side=g, n=20, caps=(True, False))
    # cuff: the flat wrist plate below the pocket, wider on the thumb side
    sweep(G_, fr, [(0.025, -0.19, 0.035, 0.12, 0.016), (0.025, -0.18, 0.035, 0.13, 0.024), (0.025, -0.02, 0.035, 0.13, 0.024),
                   (0.025, 0.0, 0.035, 0.12, 0.016)], e=10.0)
    # palm and the base of the pocket
    sweep(G_, fr, [(-0.02, -0.01, -0.005, 0.14, 0.02), (-0.02, 0.0, -0.005, 0.155, 0.03), (-0.02, 0.15, 0.0, 0.155, 0.03),
                   (-0.02, 0.16, 0.0, 0.14, 0.02)], e=6.0)
    # finger section: long and padded, curling forward into the pocket at the top
    fp = []
    for k in range(9):
        t = k / 8
        fp.append((-0.11 + 0.045 * t * t, 0.04 + 0.33 * t, 0.075 * t * t, 0.066 * (1 - 0.25 * t ** 3), 0.042 * (1 - 0.3 * t ** 3)))
    sweep(G_, fr, fp, e=5.0)
    # thumb: shorter, curling in toward the fingers
    tp = []
    for k in range(7):
        t = k / 6
        tp.append((0.105 - 0.04 * t * t, 0.0 + 0.27 * t, 0.012 + 0.07 * t * t, 0.045 * (1 - 0.25 * t ** 3), 0.034 * (1 - 0.3 * t ** 3)))
    sweep(G_, fr, tp, e=5.0)
    tr = obj('trapper', G_)
    remesh(tr, 0.008, smooth=2, lam=0.5, dec=0.35)
    for y in (-0.17, -0.15):
        cut(tr, fr(0, y, 0), a)

    def fnt(c, nrm, wr=wr, a=a, g=g, p=p):
        q = c - wr
        x, y, z = q.dot(g), q.dot(a), q.dot(p)
        if y < -0.005 and z > 0.0:
            # cuff face: team colour with a trim line near the bottom
            return SLOTS['T'] if -0.17 <= y < -0.15 else SLOTS['P']
        if y < 0.0:
            return SLOTS['S']
        if nrm.dot(p) > 0.35:
            return SLOTS['PAD']  # white pocket
        if nrm.dot(p) < -0.35:
            return SLOTS['PAD'] if y > 0.12 else SLOTS['P']
        return SLOTS['P']  # binding round the edges
    paint(tr, fnt, KIND['pad'])
    # T-trap web between thumb and fingers, kept as its own piece so the lacing stays
    # crisp: an upright lace bar, a cross bar at the top and the lacing panel behind
    W_ = Geo()
    sweep(W_, fr, [(0.0, 0.12, 0.045, 0.012, 0.009), (0.0, 0.13, 0.047, 0.014, 0.011), (0.0, 0.32, 0.066, 0.014, 0.011),
                   (0.0, 0.33, 0.066, 0.012, 0.009)], e=6.0, n=16)
    sweep_x(W_, fr, [(-0.06, 0.322, 0.072, 0.011, 0.009), (-0.055, 0.322, 0.073, 0.014, 0.011), (0.065, 0.315, 0.076, 0.014, 0.011),
                     (0.07, 0.315, 0.076, 0.011, 0.009)], e=6.0, n=16)
    nb = len(W_.f)
    sweep(W_, fr, [(0.005, 0.13, 0.03, 0.05, 0.004), (0.005, 0.14, 0.032, 0.058, 0.005), (0.005, 0.31, 0.058, 0.066, 0.005),
                   (0.005, 0.32, 0.058, 0.06, 0.004)], e=4.0, n=20)
    web = obj('trapperWeb', W_)
    for i, f in enumerate(web.data.polygons):
        f.use_smooth = True
    uv = web.data.uv_layers.new(name='slots')
    for f in web.data.polygons:
        sl = SLOTS['DARK'] if f.index < nb else SLOTS['GREY']
        for li in f.loop_indices:
            uv.data[li].uv = (sl + 0.5, KIND['pad'] + 0.5)
    tr = join([tr, web], 'trapper')

    # ---- blocker on the right hand: a square-cornered board on the back of the hand
    # with one stripe in the team colour
    wr, a, g, p = glove_frame(S, 'R')
    H = Geo()
    H.tube([(wr - a * 0.12, 0.08, 0.085), (wr - a * 0.02, 0.07, 0.074), (wr + a * 0.02, 0.064, 0.068)], side=g, n=20, caps=(True, False))
    H.ellipsoid(wr + a * 0.055, (0.055, 0.06, 0.048), axes=(g, a, -p))
    bc = wr + a * 0.09 - p * 0.075
    rings = []
    for k, off in enumerate((-0.03, -0.026, 0.026, 0.03)):
        sc = 0.96 if k in (0, 3) else 1.0
        ring = []
        for i in range(32):
            x, y = se(2 * pi * i / 32, 16)
            ring.append(bc + g * (x * 0.12 * sc) + a * (y * 0.18 * sc) - p * off)
        rings.append(ring)
    H.rings(rings, bc + p * 0.03, bc - p * 0.03)
    bl = obj('blocker', H)
    remesh(bl, 0.007, smooth=1, lam=0.4, dec=0.4)
    S0, S1 = 0.155, 0.19  # stripe band, along the hand from the wrist
    for y in (S0, S1):
        cut(bl, wr + a * y, a, lambda c, wr=wr, p=p: (c - wr).dot(-p) > 0.035)

    def fnb(c, nrm, wr=wr, a=a, p=p):
        q = c - wr
        if q.dot(-p) > 0.035:
            return SLOTS['P'] if S0 <= q.dot(a) < S1 else SLOTS['PAD']
        if q.dot(a) < 0.0:
            return SLOTS['S']
        return SLOTS['P']
    paint(bl, fnb, KIND['pad'])
    return tr, bl


# ------------------------------------------------------------------ sticks

def stick_geo(goalie=False):
    """Stick in its own frame: heel at the origin, blade along +x lying on the ice,
    forehand face toward +z, shaft rising at the lie angle (135 deg to the blade)."""
    g = Geo()
    u = V(-cos(pi / 4), sin(pi / 4), 0)  # heel -> knob
    L = 1.32 if goalie else 1.24
    nf = V(0, 0, 1)
    side = u.cross(nf)
    pts = []
    for k in range(11):
        t = k / 10
        w = lerp(0.016, 0.0145, ss(0.0, 0.25, t)) if not goalie else lerp(0.018, 0.017, t)
        d = lerp(0.011, 0.0125, ss(0.0, 0.25, t)) if not goalie else 0.014
        pts.append((u * (0.05 + t * L), w, d))
    g.tube(pts, side=side, n=12, e=3.0, caps=(False, True))
    slots_shaft = len(g.f)
    # hosel blends the shaft into the heel
    g.tube([(u * 0.07, 0.017, 0.012), (u * 0.02, 0.016, 0.01), (V(0.01, 0.012, 0), 0.014, 0.008)], side=side, n=10, e=3.0)
    if goalie:
        # paddle: the wide lower part of the shaft
        g.tube([(u * 0.04, 0.048, 0.013), (u * 0.35, 0.048, 0.013), (u * 0.62, 0.045, 0.013), (u * 0.66, 0.02, 0.013)],
               side=side, n=12, e=4.0)
    # blade: profile pushed out to thickness and curved toward the forehand
    BL = 0.39 if goalie else 0.3
    H0, H1 = (0.09, 0.095) if goalie else (0.068, 0.078)
    secs = []
    for k in range(13):
        t = k / 12
        x = t * BL
        hgt = lerp(H0, H1, t) * (1 - 0.65 * ss(0.85, 1.0, t))
        secs.append((x, hgt, 0.006 if t < 0.95 else 0.004))
    rings = []
    for x, hgt, th in secs:
        curve = 0.028 * (x / BL) ** 2
        ring = []
        for i in range(12):
            a, b = se(2 * pi * i / 12, 5)
            ring.append(V(x, hgt / 2 + b * hgt / 2, curve + a * th))
        rings.append(ring)
    g.rings(rings, None, V(BL, secs[-1][1] / 2, 0.028))
    ob = obj('goalieStick' if goalie else 'stick', g)
    smooth_shade(ob)
    knob_t = 0.05 + L

    def fn(c, nrm):
        along = c.dot(u)
        if c.y < 0.1 and c.x > 0.015:
            return SLOTS['TAPE'] if (0.04 < c.x < (BL - 0.04)) and not goalie else SLOTS['BLADE']
        if along > knob_t - 0.13:
            return SLOTS['KNOB']
        if goalie and along < 0.66:
            return SLOTS['ACCENT']
        if 0.55 < along < 0.75:
            return SLOTS['ACCENT']
        return SLOTS['SHAFT']
    paint(ob, fn, KIND['stick'])
    knob = u * knob_t
    return ob, knob


# ------------------------------------------------------------------ pose authoring

def two_bone(a, t, l1, l2, pole):
    d = t - a
    dist = max(1e-4, min(d.length, l1 + l2 - 1e-4))
    dn = d.normalized()
    ca = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)
    ang = math.acos(max(-1, min(1, ca)))
    pl = (pole - dn * pole.dot(dn)).normalized()
    j = a + dn * (l1 * cos(ang)) + pl * (l1 * sin(ang))
    return j, a + dn * dist


Rb = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))  # game -> Blender rotation


def basis(d, p):
    x = d.normalized()
    z = (p - x * p.dot(x)).normalized()
    y = z.cross(x)
    return Matrix((x, y, z)).transposed()


class Poser:
    """Sets bones in armature space (game frame) for authoring clips."""

    def __init__(self, arm, S):
        self.arm = arm
        self.S = S
        for pb in arm.pose.bones:
            pb.rotation_mode = 'QUATERNION'

    def reset(self):
        for pb in self.arm.pose.bones:
            pb.location = (0, 0, 0)
            pb.rotation_quaternion = (1, 0, 0, 0)
        bpy.context.view_layer.update()

    def head(self, bn):
        return Gm(self.arm.pose.bones[bn].head)

    def orient(self, bn, R, at=None):
        """Rotate bone bn by R (game frame, relative to its rest orientation)."""
        pb = self.arm.pose.bones[bn]
        rest = self.arm.data.bones[bn].matrix_local
        m = (Rb @ R @ Rb.transposed() @ rest.to_3x3()).to_4x4()
        m.translation = B(at) if at is not None else pb.head.copy()
        pb.matrix = m
        bpy.context.view_layer.update()

    def aim(self, bn, direction, pole, rest_pole, at=None):
        """Point bone bn along `direction` with its rest `rest_pole` side turned to `pole`."""
        h, t, _ = self.S[bn]
        R = basis(direction, pole) @ basis(t - h, rest_pole).transposed()
        self.orient(bn, R, at)

    def key(self, frame, bones=None):
        for pb in self.arm.pose.bones:
            if bones and pb.name not in bones:
                continue
            pb.keyframe_insert('rotation_quaternion', frame=frame)
            pb.keyframe_insert('location', frame=frame)


def save_action(arm, name, fn, frames):
    arm.animation_data_create()
    act = bpy.data.actions.new(name)
    arm.animation_data.action = act
    for f in frames:
        fn(f)
    act.use_fake_user = True
    tr = arm.animation_data.nla_tracks.new()
    tr.name = name
    tr.strips.new(name, int(frames[0]), act)
    arm.animation_data.action = None


def yaw_roll(yaw, roll=0.0):
    return Matrix.Rotation(yaw, 3, 'Y') @ Matrix.Rotation(roll, 3, 'Z')


def leg(P, S, n, foot, knee_dir, yaw=0.0, roll=0.0):
    """Place the ankle at `foot` with the skate flat on the ice (turned by yaw)."""
    hip = P.head('thigh_' + n)
    l1 = (S['thigh_' + n][1] - S['thigh_' + n][0]).length
    l2 = (S['shin_' + n][1] - S['shin_' + n][0]).length
    j, e = two_bone(hip, foot, l1, l2, knee_dir)
    P.aim('thigh_' + n, j - hip, knee_dir, V(0, 0, 1))
    P.aim('shin_' + n, e - j, knee_dir, V(0, 0, 1))
    P.orient('foot_' + n, yaw_roll(yaw, roll))


def arm_to(P, S, n, hand, elbow_dir, grip=None):
    sh = P.head('upperarm_' + n)
    l1 = (S['upperarm_' + n][1] - S['upperarm_' + n][0]).length
    l2 = (S['forearm_' + n][1] - S['forearm_' + n][0]).length
    j, e = two_bone(sh, hand, l1, l2, elbow_dir)
    P.aim('upperarm_' + n, j - sh, elbow_dir, V(0, 0, -1))
    P.aim('forearm_' + n, e - j, elbow_dir, V(0, 0, -1))
    wr, a, g, p = glove_frame(S, n)
    P.aim('hand_' + n, e - j, grip if grip is not None else V(0, 0, 1), g)


def spine_pose(P, lean, twist=0.0, hips_y=1.0, hips_off=V(0, 0, 0)):
    """lean: forward bend split over spine + chest; twist about the vertical."""
    P.orient('hips', Matrix.Rotation(twist * 0.3, 3, 'Y') @ Matrix.Rotation(lean * 0.2, 3, 'X'), at=V(hips_off.x, hips_y, hips_off.z))
    P.orient('spine', Matrix.Rotation(twist * 0.6, 3, 'Y') @ Matrix.Rotation(lean * 0.6, 3, 'X'))
    P.orient('chest', Matrix.Rotation(twist, 3, 'Y') @ Matrix.Rotation(lean, 3, 'X'))
    P.orient('neck', Matrix.Rotation(twist * 0.5, 3, 'Y') @ Matrix.Rotation(lean * 0.35, 3, 'X'))
    P.orient('head', Matrix.Rotation(twist * 0.2, 3, 'Y'))


def stick_pose(P, knob, heel):
    rest = P.arm.data.bones['stick'].matrix_local
    rd = Gm(rest.to_3x3() @ Vector((0, 1, 0)))
    q = rd.rotation_difference((heel - knob).normalized())
    P.orient('stick', q.to_matrix(), at=knob)


# ------------------------------------------------------------------ assembly

def build(goalie=False):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    random.seed(7)
    S = skeleton(goalie)
    cloth = mat('Cloth', (0.8, 0.8, 0.8), 0.82)
    gloss = mat('Gloss', (0.8, 0.8, 0.8), 0.32)
    skin = mat('Skin', (0.85, 0.62, 0.48), 0.55)
    hairm = mat('Hair', (0.12, 0.08, 0.05), 0.8)
    eye = mat('Eye', (0.9, 0.9, 0.9), 0.15)
    steel = mat('Steel', (0.85, 0.87, 0.9), 0.22, metal=1.0)
    visor = mat('Visor', (0.75, 0.85, 0.95), 0.05, alpha=0.25)
    stickm = mat('Stick', (0.1, 0.1, 0.1), 0.38)
    number = mat('Number', (1, 1, 1), 0.8)
    crest = mat('Crest', (1, 1, 1), 0.8)

    pieces = []  # (object, bones or rigid bone)
    J = jersey(S, goalie)
    jersey_bones = ['hips', 'spine', 'chest', 'neck', 'clavicle_L', 'clavicle_R', 'upperarm_L', 'upperarm_R', 'forearm_L', 'forearm_R']
    Br = breezers(S, goalie)
    So = socks(S, goalie)
    Hd, Ey, Hr = head(S)
    boots, holders, steels = skates(S, goalie)
    # stick, held at rest roughly where a player carries it
    St, knob_local = stick_geo(goalie)
    side = -1  # right-handed shot: blade on the player's right
    heel = V(-0.45, 0.02, 0.78) if not goalie else V(-0.2, 0.02, 0.6)
    # orient: blade toward the outside, forehand facing forward-left
    yaw = math.radians(-60) if not goalie else math.radians(-90)
    R = Matrix.Rotation(yaw, 3, 'Y')
    # geometry stays in the stick's own frame; the object is placed at rest
    St.matrix_world = Matrix.Translation(B(heel)) @ (Rb @ R @ Rb.transposed()).to_4x4()
    bpy.context.view_layer.update()
    knob = R @ knob_local + heel
    arm = build_armature('Goalie' if goalie else 'Skater', S, (knob, heel))

    # decals: back number, sleeve numbers, crest on the chest
    dec = []
    if not goalie:
        dec.append((decal('numberBack', J, V(0, 1.27, -0.15), V(0, 0, -1), V(0, 1, 0), 0.26, 0.2, number), jersey_bones))
        for s in (1, -1):
            n = 'L' if s > 0 else 'R'
            sh, el = S['upperarm_' + n][0], S['upperarm_' + n][1]
            c = sh + (el - sh) * 0.47
            out = V(s, 0, 0)
            dec.append((decal('numberSleeve' + n, J, c, out, (sh - el).normalized(), 0.09, 0.075, number, nx=6, ny=5), jersey_bones))
        dec.append((decal('crest', J, V(0, 1.27, 0.15), V(0, 0, 1), V(0, 1, 0), 0.2, 0.2, crest), jersey_bones))
    else:
        dec.append((decal('numberBack', J, V(0, 1.27, -0.18), V(0, 0, -1), V(0, 1, 0), 0.3, 0.22, number), jersey_bones))
        dec.append((decal('crest', J, V(0, 1.26, 0.18), V(0, 0, 1), V(0, 1, 0), 0.22, 0.22, crest), jersey_bones))
    dec.append((decal('crestPants', Br, V(0.17 if not goalie else 0.19, 0.84, 0.1), V(1, 0, 0.9), V(0, 1, 0), 0.075, 0.075, crest, nx=5, ny=5),
                ['hips', 'thigh_L', 'thigh_R']))

    def jersey_allow(p, bn):
        sl, s_, t = is_sleeve(p, S)
        arm = bn.startswith(('upperarm', 'forearm'))
        if not sl:
            return not arm and not (bn.startswith('clavicle') and p.y < 1.3)
        n = 'L' if s_ > 0 else 'R'
        if arm or bn.startswith('clavicle'):
            return bn.endswith(n)
        return bn == 'chest' and t < 0.3
    weigh(J, S, jersey_bones, allow=jersey_allow)
    def leg_allow(p, bn):
        # each leg's cloth follows only its own leg bones; without this the inside of
        # one leg blends toward the other leg's bones and balloons when the legs spread
        # or cross. Only the crotch seam of the breezers may share both thighs.
        if bn.endswith('_L'):
            return p.x >= 0.0
        if bn.endswith('_R'):
            return p.x <= 0.0
        return True

    weigh(Br, S, ['hips', 'spine', 'thigh_L', 'thigh_R'], allow=leg_allow)
    # the crotch rides with the pelvis, so it isn't stretched between the legs
    pull_to(Br, 'hips', lambda p: (1 - ss(0.0, 0.08, abs(p.x))) * ss(0.72, 0.86, p.y))
    weigh(So, S, ['thigh_L', 'thigh_R', 'shin_L', 'shin_R', 'foot_L', 'foot_R'], allow=leg_allow)
    weigh(Hd, S, ['chest', 'neck', 'head'])
    for d, bones in dec:
        weigh(d, S, bones, allow=jersey_allow if 'clavicle_L' in bones else leg_allow if 'thigh_L' in bones else None)
    rigid(Ey, 'head')
    rigid(Hr, 'head')
    for o, n in zip(boots, 'LR'):
        rigid(o, 'foot_' + n)
    for o, n in zip(holders, 'LR'):
        rigid(o, 'foot_' + n)
    for o, n in zip(steels, 'LR'):
        rigid(o, 'foot_' + n)
    if not goalie:
        Gl = gloves(S)
        for o, n in zip(Gl, 'LR'):
            weigh(o, S, ['forearm_' + n, 'hand_' + n])
        Hm, Vi, Sp = helmet()
        for o in (Hm, Vi, Sp):
            rigid(o, 'head')
        extra_gloss = [Hm]
        extra_cloth = Gl
    else:
        Pads = goalie_pads(S)
        for o, n in zip(Pads, 'LR'):
            weigh(o, S, ['thigh_' + n, 'shin_' + n], override=lambda p: None)
            split_pad(o, n)
        Tr, Bl = blocker_trapper(S)
        weigh(Tr, S, ['forearm_L', 'hand_L'])
        weigh(Bl, S, ['forearm_R', 'hand_R'])
        Mk, Cg = goalie_mask()
        rigid(Mk, 'head')
        rigid(Cg, 'head')
        extra_gloss = [Mk]
        extra_cloth = Pads + [Tr, Bl]
        Vi = Sp = None

    cloth_ob = join([J, Br, So] + extra_cloth, 'Kit')
    set_mat(cloth_ob, cloth)
    gl = [cloth_ob]
    gloss_ob = join(extra_gloss + boots + holders + ([Sp] if Sp else []), 'Hard')
    set_mat(gloss_ob, gloss)
    st_ob = join(steels, 'Blades')
    set_mat(st_ob, steel)
    set_mat(Hd, skin)
    Hd.name = 'Skin'
    set_mat(Ey, eye)
    Ey.name = 'Eyes'
    set_mat(Hr, hairm)
    Hr.name = 'Hair'
    num_obs = [d for d, _ in dec if d.data.materials[0] == number]
    crest_obs = [d for d, _ in dec if d.data.materials[0] == crest]
    nob = join(num_obs, 'Numbers') if num_obs else None
    cob = join(crest_obs, 'Crests')
    skinned = [cloth_ob, gloss_ob, st_ob, Hd, Ey, Hr, cob] + ([nob] if nob else [])
    if Vi:
        set_mat(Vi, visor)
        Vi.name = 'Visor'
        skinned.append(Vi)
    if goalie:
        set_mat(Cg, steel)
        Cg.name = 'Cage'
        skinned.append(Cg)
    for o in skinned:
        bind(o, arm)
    set_mat(St, stickm)
    St.name = 'GoalieStick' if goalie else 'Stick'
    # parent the stick to the stick bone, keeping its rest placement
    mw = St.matrix_world.copy()
    St.parent = arm
    St.parent_type = 'BONE'
    St.parent_bone = 'stick'
    bpy.context.view_layer.update()
    St.matrix_world = mw
    bpy.context.view_layer.update()

    # ----- authored clips (keyed at 24 fps)
    P = Poser(arm, S)
    SB = ['stick']

    def stick_in_hand(n, direction, grip_from_knob=0.06):
        hand = P.head('hand_' + n) + (P.head('hand_' + n) - P.head('forearm_' + n)).normalized() * 0.045
        d = direction.normalized()
        knob = hand - d * grip_from_knob
        stick_pose(P, knob, knob + d)

    if not goalie:
        def celebrate(f):
            P.reset()
            t = f / 48.0
            pump = ss(0.0, 0.4, t) * (1 - 0.25 * ss(0.8, 1.0, t))
            beat = sin(t * pi * 6) * 0.05 * ss(0.35, 0.5, t)
            spine_pose(P, lerp(0.35, -0.12, pump), twist=0.18 * pump, hips_y=lerp(0.9, 0.95, pump))
            leg(P, S, 'L', V(0.17, 0.165, lerp(0.12, 0.05, pump)), V(0, 0, 1), yaw=0.15)
            lift = 0.22 * ss(0.15, 0.4, t) * (1 - ss(0.85, 1.0, t))
            leg(P, S, 'R', V(-0.15, 0.165 + lift, lerp(-0.06, 0.12, lift * 4)), V(0, 0.3, 1), yaw=-0.1)
            arm_to(P, S, 'R', V(-0.3, lerp(1.0, 1.92, pump) + beat, lerp(0.35, 0.22, pump)), V(-1, -0.4, -0.2))
            arm_to(P, S, 'L', V(0.28, lerp(1.0, 1.55, pump) - beat, lerp(0.35, 0.3, pump)), V(1, -0.7, 0))
            d = V(-0.35, -0.9, 0.6).lerp(V(-0.15, 1.0, -0.05), pump)
            stick_in_hand('R', d)
            P.key(f)
        save_action(arm, 'Celebrate', celebrate, list(range(0, 49, 3)))

        def fall(f):
            P.reset()
            k = ss(0.0, 1.0, f / 24.0)
            spine_pose(P, lerp(0.4, 0.2, k), twist=0.2 * k, hips_y=lerp(0.88, 0.2, k), hips_off=V(0, 0, lerp(0, 0.05, k)))
            leg(P, S, 'L', V(0.2, lerp(0.165, 0.09, k), lerp(0.05, -0.5, k)), V(0, -0.3 * k, 1), yaw=0.2 * k)
            leg(P, S, 'R', V(-0.22, lerp(0.165, 0.1, k), lerp(-0.05, -0.55, k)), V(0, -0.3 * k, 1), yaw=-0.25 * k)
            arm_to(P, S, 'L', V(0.42, lerp(0.95, 0.14, k), lerp(0.35, 0.62, k)), V(1, 0, -0.5))
            arm_to(P, S, 'R', V(-0.42, lerp(0.95, 0.14, k), lerp(0.35, 0.66, k)), V(-1, 0, -0.5))
            stick_in_hand('R', V(-0.35, lerp(-0.9, -0.1, k), 0.6))
            P.key(f)
        save_action(arm, 'Fall', fall, list(range(0, 25, 3)))
    else:
        def butterfly(f):
            # b = 0: athletic ready stance (knees bent, sitting back, chest over the knees).
            # b = 1: butterfly. Both knees drop together straight down under the hips,
            # the shins flare out to the sides and the pads land with their faces to the
            # shooter and their inside edges flat on the ice.
            P.reset()
            b = f / 24.0
            e = ss(0.0, 1.0, b)          # hips and knees: an even drop
            fl = ss(0.05, 0.9, b)        # pads flare as the knees come down
            spine_pose(P, lerp(0.42, 0.12, e), hips_y=lerp(0.72, 0.5, e), hips_off=V(0, 0, lerp(-0.08, -0.04, e)))
            l1 = (S['thigh_L'][1] - S['thigh_L'][0]).length
            l2 = (S['shin_L'][1] - S['shin_L'][0]).length
            for s, n in ((1, 'L'), (-1, 'R')):
                knee = V(s * lerp(0.165, 0.12, e), lerp(0.42, 0.135, e), lerp(0.2, 0.1, e))
                ank = V(s * lerp(0.27, 0.52, fl), lerp(0.165, 0.135, fl), lerp(-0.02, 0.02, fl))
                hip = P.head('thigh_' + n)
                kd = (knee - (hip + ank) / 2).normalized()
                j, en = two_bone(hip, ank, l1, l2, kd)
                P.aim('thigh_' + n, j - hip, V(0, 0, 1), V(0, 0, 1))
                # pad face (front of the shin) stays toward the shooter all the way down
                pole = V(0, 0.08 * e, 1)
                P.aim('shin_' + n, en - j, pole, V(0, 0, 1))
                # the skate turns with the shin, toes out a touch
                h_, t_, _ = S['shin_' + n]
                Rs = basis(en - j, pole) @ basis(t_ - h_, V(0, 0, 1)).transposed()
                # on the ice the lower pad sweeps back a little at each pad bone, so the
                # pads lie in a gentle curve instead of a straight line
                # (and the toes curl up a touch, as real pads do)
                bend, curl = 0.2 * fl, 0.07 * fl
                C1 = Matrix.Rotation(s * bend, 3, 'Y') @ Matrix.Rotation(s * curl, 3, 'Z')
                C2 = Matrix.Rotation(s * bend * 2, 3, 'Y') @ Matrix.Rotation(s * curl * 2, 3, 'Z')
                P.orient('pad1_' + n, C1 @ Rs)
                P.orient('pad2_' + n, C2 @ Rs)
                P.orient('foot_' + n, C2 @ Rs @ yaw_roll(s * lerp(0.12, 0.3, fl)))
            arm_to(P, S, 'L', V(0.42, lerp(0.85, 0.62, e), 0.42), V(1, -0.5, -0.3))
            arm_to(P, S, 'R', V(-0.4, lerp(0.75, 0.52, e), 0.42), V(-1, -0.5, -0.3))
            stick_in_hand('R', V(0.2, -1, 0.35), 0.3)
            P.key(f)
        save_action(arm, 'Butterfly', butterfly, list(range(0, 25, 3)))
    P.reset()

    for o in bpy.data.objects:
        if o.type == 'MESH':
            o.data.validate()
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, 'goalie.glb' if goalie else 'skater.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_animation_mode='NLA_TRACKS', export_skins=True,
                              export_apply=False, export_yup=True, export_texcoords=True, export_normals=True,
                              export_materials='EXPORT', export_image_format='NONE' if False else 'AUTO', export_def_bones=False)
    tris = sum(len(o.data.polygons) for o in bpy.data.objects if o.type == 'MESH')
    print('wrote', path, 'faces', tris, {o.name: len(o.data.polygons) for o in bpy.data.objects if o.type == 'MESH'})


if __name__ == '__main__':
    build(False)
    build(True)
