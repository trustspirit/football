// Broadcast view: the men as one body made in Blender (js/view-mesh.js, tools/men.py), put on the joints of
// View.Body and drawn with WebGL onto a sheet; the stage lays each of them on its picture in his turn.
//   Figure.get() -> { begin(cam, dpr), add(J, S, kit, no, opts) -> cell or null, render() -> false when the context
//                   is lost, put(ctx, cell), done() }, or null where there is no WebGL 2. opts as Man.draw, and down
//   Figure.bones(J, S, face, down) -> 3 x 4 matrices, model to world, seen from his hips
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const View = isNode ? null : root.View;
  const { HL, KL, AL, TL, CH, SL, EL, WL, HD, NJ } = isNode ? require('./view-body.js') : View.Body;
  const Mesh = isNode ? require('./view-mesh.js') : View.Mesh;
  const { HAIR, SKIN } = isNode ? require('./view-man.js') : View.Man;
  const NB = Mesh.bones.length; const SIZE = 1.83 / 1.69; // a man of the view against the model
  const BONE = Object.fromEntries(Mesh.bones.map((n, i) => [n, i]));

  // ---------- vectors, out of a pool that is used again for every man ----------
  const POOL = Array.from({ length: 640 }, () => new Float64Array(3)); let used = 0;
  const vec = (x, y, z) => { const v = POOL[used++]; v[0] = x; v[1] = y; v[2] = z; return v; };
  const sub = (a, b) => vec(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const plus = (a, b, k = 1) => vec(a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const unit = (a) => { const l = len(a) || 1; return vec(a[0] / l, a[1] / l, a[2] / l); };
  const cross = (a, b) => vec(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
  const square = (r, d) => unit(plus(r, d, -dot(r, d))); // r, turned square to d

  // ---------- the model at rest: where each bone starts, which way it goes, which way is his right ----------
  const REST = [];
  (() => {
    const J = Mesh.joints; const at = (k, s = 1) => vec(J[k][0] * s, J[k][1], J[k][2]); const right = vec(-1, 0, 0);
    const set = (name, o, d, r, l = 0) => { const dd = unit(d); const rr = square(r, dd); REST[BONE[name]] = [o, dd, rr, cross(rr, dd)].map((v) => Float64Array.from(v)).concat(l); };
    const up = sub(at('CH'), at('HC')); const neck = sub(at('HD'), at('CH'));
    set('hips', at('HC'), up, right); set('waist', vec(0, -0.026, 1.1), up, right); set('chest', at('CH'), up, right); set('neck', at('CH'), neck, right, len(neck)); set('head', at('HD'), vec(0, 0, 1), right);
    for (const [n, s] of [['L', 1], ['R', -1]]) {
      const u = sub(at('E', s), at('S', s)); const f = sub(at('W', s), at('E', s)); const hinge = cross(unit(u), unit(f)); const t = sub(at('K', s), at('H', s)); const c = sub(at('A', s), at('K', s));
      set('uarm' + n, at('S', s), u, hinge, len(u)); set('fore' + n, at('E', s), f, hinge, len(f)); set('hand' + n, at('W', s), f, hinge);
      set('thigh' + n, at('H', s), t, right, len(t)); set('shin' + n, at('K', s), c, vec(-Math.cos(0.12), -Math.sin(0.12) * s, 0), len(c)); set('foot' + n, at('A', s), sub(at('T', s), at('A', s)), vec(-Math.cos(Mesh.toe), -Math.sin(Mesh.toe) * s, 0));
    }
    used = 0;
  })();

  // ---------- on a man's joints ----------
  const M = new Float32Array(NB * 12); const P = Array.from({ length: NJ }, () => new Float64Array(3));
  const SIDES = ['L', 'R'].map((n) => ['uarm', 'fore', 'hand', 'thigh', 'shin', 'foot'].map((b) => BONE[b + n]));
  function put(b, o, d, r, k, l) { // l: how long the bone is there (without: as it is)
    const [ro, rd, rr, rq, rl] = REST[b]; const x = square(r, d); const q = cross(d, x); const along = l ? l / rl : k; // (the pitch is a left-handed world, the model a right-handed one)
    for (let i = 0; i < 3; i++) {
      let t = o[i];
      for (let j = 0; j < 3; j++) { const v = k * (x[i] * rr[j] + q[i] * rq[j]) + along * d[i] * rd[j]; M[b * 12 + i * 4 + j] = v; t -= v * ro[j]; }
      M[b * 12 + i * 4 + 3] = t;
    }
  }
  function bones(J, S, face, down = 0) {
    used = 0;
    for (let j = 0; j < NJ; j++) for (let i = 0; i < 3; i++) P[j][i] = J[j * 3 + i] - J[i];
    const k = SIZE * S; const up = unit(sub(P[CH], P[0])); const hips = square(sub(P[HL + 1], P[HL]), up); const chest = square(sub(P[SL + 1], P[SL]), up); const front = cross(chest, up);
    const knees = vec((P[KL][0] + P[KL + 1][0]) / 2, (P[KL][1] + P[KL + 1][1]) / 2, (P[KL][2] + P[KL + 1][2]) / 2); const low = unit(plus(up, unit(sub(P[0], knees)), 0.45));
    put(BONE.hips, P[0], low, hips, k); put(BONE.waist, plus(P[0], P[CH], 0.45), unit(plus(low, up)), unit(plus(hips, chest)), k); put(BONE.chest, P[CH], up, chest, k);

    let turn = 0;
    if (face) turn = Math.max(-1.35, Math.min(1.35, Math.atan2(face[0] * chest[0] + face[1] * chest[1], face[0] * front[0] + face[1] * front[1]))) * (1 - Math.min(1, Math.max(0, (down - 0.05) / 0.4)));
    const top = unit(sub(P[HD], P[CH])); const ear = square(plus(plus(vec(0, 0, 0), chest, Math.cos(turn)), front, -Math.sin(turn)), top);
    const head = plus(plus(P[HD], cross(ear, top), 0.04 * k), top, 0.034 * k); const neck = sub(head, P[CH]);
    put(BONE.neck, P[CH], unit(neck), unit(plus(chest, ear, 0.8)), k, len(neck)); put(BONE.head, head, top, ear, k);

    for (let i = 0; i < 2; i++) {
      const [uarm, fore, hand, thigh, shin, foot] = SIDES[i];
      const s = plus(P[SL + i], chest, (i ? -0.02 : 0.02) * k); const u0 = sub(P[EL + i], s); const f0 = sub(P[WL + i], P[EL + i]); const u = unit(u0); const f = unit(f0);
      const elbow = unit(plus(cross(f, u), plus(cross(front, u), chest, 0.6), 0.2)); // the way it bends; hanging straight, as if it bent forwards
      put(uarm, s, u, elbow, k, len(u0)); put(fore, P[EL + i], f, elbow, k, len(f0)); put(hand, P[WL + i], f, elbow, k);

      const t0 = sub(P[KL + i], P[HL + i]); const c0 = sub(P[AL + i], P[KL + i]); const t = unit(t0); const c = unit(c0); const toe = unit(sub(P[TL + i], P[AL + i])); const flat = Math.hypot(toe[0], toe[1]);
      const across = vec(-toe[1] / (flat || 1), toe[0] / (flat || 1), 0); const bend = cross(t, c); const knee = plus(vec(0, 0, 0), bend, dot(bend, hips) < 0 ? -0.3 : 1); const leg = plus(knee, hips, 0.25);
      const agree = Math.max(0, dot(across, unit(leg))) * flat; const r = unit(plus(leg, across, 0.22 * agree)); const side = square(plus(r, across, 0.6 * agree), c);
      put(thigh, P[HL + i], t, r, k, len(t0)); put(shin, P[KL + i], c, side, k, len(c0));
      const ahead = cross(c, side); const roll = plus(side, plus(ahead, toe), -dot(side, toe) / Math.max(0.08, 1 + dot(ahead, toe))); const sole = Math.pow(flat * Math.max(0, dot(across, unit(roll))), 2);
      put(foot, P[AL + i], toe, unit(plus(plus(vec(0, 0, 0), across, sole), roll, 1.02 - sole)), k);
    }
    return M;
  }

  // ---------- his place on the sheet ----------
  const WIDE = 2048; const HIGH = 1408;
  function pack(cells) { // -> how much smaller than on the picture they had to be made
    cells.sort((a, b) => b.h - a.h);
    for (let q = Math.min(1, WIDE / 1.02 / Math.max(1, ...cells.map((c) => c.w)), HIGH / 1.02 / Math.max(1, cells.length ? cells[0].h : 1)); ; q *= 0.88) {
      let x = 0; let y = 0; let row = 0;
      for (const c of cells) {
        c.pw = Math.ceil(c.w * q); c.ph = Math.ceil(c.h * q);
        if (x + c.pw > WIDE) { x = 0; y += row; row = 0; }
        c.sx = x; c.sy = y; x += c.pw + 1; row = Math.max(row, c.ph + 1);
      }
      if (y + row <= HIGH + 1) return q;
    }
  }
  const HAIRS = { wild: 'long', dreads: 'long', helmet: 'short' };
  const hairOf = (cut) => (cut === 'bald' ? null : Mesh.range['hair_' + (HAIRS[cut] || cut)] || Mesh.range.hair_short);

  const VERTEX = `#version 300 es
  precision highp float;
  layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNormal; layout(location=2) in vec4 aBone; layout(location=3) in vec4 aHold; layout(location=4) in vec4 aMore;
  uniform vec4 uBone[${NB * 3}]; uniform mat4 uView; uniform vec2 uInk; uniform float uDeep;
  out vec3 vNormal; out vec3 vAt; out vec3 vRest; flat out int vPart; out float vOpen; out float vEdge;
  void main() {
    vec4 p = vec4(aPos * (32767.0 / 15000.0), 1.0); vec3 at = vec3(0.0); vec3 n = vec3(0.0); float all = aHold.x + aHold.y + aHold.z + aHold.w;
    for (int k = 0; k < 4; k++) {
      float w = aHold[k] / all; if (w <= 0.0) continue; int b = int(aBone[k] + 0.5) * 3;
      at += w * vec3(dot(uBone[b], p), dot(uBone[b + 1], p), dot(uBone[b + 2], p)); n += w * vec3(dot(uBone[b].xyz, aNormal), dot(uBone[b + 1].xyz, aNormal), dot(uBone[b + 2].xyz, aNormal));
    }
    n = normalize(n); gl_Position = uView * vec4(at, 1.0); int part = int(aMore.x + 0.5);
    if (uInk.x > 0.0) {
      vec2 d = (uView * vec4(n, 0.0)).xy; float l = length(d / uInk); d /= max(l, 1e-6);
      if (part == 0 && p.z > 1.47 && p.z < 1.66) d *= 1.0 - max(1.0 - smoothstep(-0.10, -0.075, p.y), smoothstep(0.066, 0.074, abs(p.x)) * 0.75);
      if (part == 6) d *= 0.6;
      gl_Position.xy += d * gl_Position.w;
    }
    float under = part == 2 ? smoothstep(0.775, 0.80, p.z) : part == 0 && p.z < 1.40 ? 0.35 : part == 3 ? 0.35 * smoothstep(0.12, 0.10, p.z) : 0.0;
    gl_Position.z += under * 0.10 * uDeep * gl_Position.w;
    vNormal = n; vAt = p.xyz; vRest = aNormal; vPart = part; vOpen = aMore.y / 255.0; vEdge = aMore.z / 255.0 * 0.06;
  }`;
  const FRAGMENT = `#version 300 es
  precision highp float; precision highp int;
  in vec3 vNormal; in vec3 vAt; in vec3 vRest; flat in int vPart; in float vOpen; in float vEdge; out vec4 colour;
  uniform vec3 uLight[10]; uniform vec3 uShade[10]; uniform vec3 uSun; uniform float uDim; uniform vec4 uLook; uniform vec2 uKit; uniform sampler2D uDigits; uniform bool uLine; uniform vec3 uBrow; uniform float uFine;
  float number(vec2 p) {
    if (p.x < 0.02 || p.x > 0.98 || p.y < 0.03 || p.y > 0.97) return 0.0;
    bool two = uKit.x > 9.5; float d = two ? (p.x < 0.5 ? floor(uKit.x / 10.0) : mod(uKit.x, 10.0)) : uKit.x; float x = two ? fract(p.x * 2.0) : p.x * 2.0 - 0.5; if (x < 0.0 || x > 1.0) return 0.0;
    return textureGrad(uDigits, vec2((d + x) / 10.0, 1.0 - p.y), dFdx(p) * vec2(0.2, 1.0), dFdy(p) * vec2(0.2, 1.0)).a;
  }
  float spot(vec2 p, vec2 at, vec2 r, float soft) { return 1.0 - smoothstep(1.0 - soft, 1.0 + soft, length((p - at) / r)); }
  void main() {
    if (uLine) { colour = vec4(vec3(0.082), 1.0); return; }
    vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal); vec3 r = vAt; int c = vPart; float ax = abs(r.x); float digit = 0.0;
    if (vPart == 1) {
      if (uKit.y > 0.5 && r.z > 1.165 && r.z < 1.225 && ax < 0.205 || vEdge < 0.017) c = 7;
      if (normalize(vRest).y > 0.15 && uKit.x > 0.5) digit = number(vec2(0.5 - r.x / 0.34, (r.z - 1.005) / 0.275));
    } else if (vPart == 2) { if (vEdge < 0.012) c = 7; }
    else if (vPart == 3) { if (r.z > 0.374) c = 7; }
    else if (vPart == 6 && uLook.w > 0.5) c = 9;
    float lit = gl_FrontFacing ? smoothstep(-0.05, 0.05, dot(n, uSun) - 0.10 + (vOpen - 0.80) * 0.45) * (1.0 - uDim) : 0.0;
    vec3 col = mix(uShade[c], uLight[c], lit);
    if (vPart == 4 && r.z < -0.002) col = uShade[4] * 0.55;
    col = mix(col, mix(uShade[8], uLight[8], lit), digit);
    if (vPart == 0 && r.z > 1.44) {
      vec2 f = vec2(ax, (r.z - 1.455) / 0.935 + 1.455); float front = step(r.y, -0.082);
      if (uLook.y > 0.05) {
        float low = 1.527 + max(0.0, ax - 0.045) * 1.35; float beard = step(f.y, low) * step(r.y, -0.02) * step(1.462, f.y + max(0.0, -0.02 - r.y) * 0.08);
        col = mix(col, mix(uShade[5], uLight[5], lit), beard * (1.0 - spot(f, vec2(0.0, 1.5125), vec2(0.026, 0.010), 0.2)) * min(0.95, uLook.y * 1.05));
      }
      float mouth = uLook.z > 0.5 ? spot(f, vec2(0.0, 1.505), vec2(0.022, 0.015), 0.15) : spot(f, vec2(0.0, 1.512), vec2(0.024, 0.0045), 0.3);
      col = mix(col, uBrow, front * uFine * spot(f, vec2(0.034, 1.604 - abs(ax - 0.030) * 0.12), vec2(0.021, 0.0055), 0.2));
      col = mix(col, vec3(0.10, 0.08, 0.07), front * uFine * spot(f, vec2(0.033, 1.581), vec2(0.0135, 0.0085), 0.15));
      col = mix(col, uLook.z > 0.5 ? vec3(0.35, 0.12, 0.09) : uShade[0] * 0.62, front * uFine * mouth);
    }
    colour = vec4(col, 1.0);
  }`;

  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const towards = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
  const colours = new WeakMap(); // kit -> look -> { shade, light, brow }
  function dressed(kit, look) {
    let of = colours.get(kit); if (!of) colours.set(kit, of = new WeakMap());
    let c = of.get(look); if (c) return c;
    const hair = rgb(look.cut === 'helmet' ? '#23262e' : HAIR[look.hair] || HAIR.dark); const skin = SKIN[look.skin] || SKIN[3];
    const pairs = [skin, kit.shirt, kit.shorts, kit.sock, kit.boot, null, skin, kit.trim, kit.num || kit.trim, kit.glove || skin].map((p) => (p ? p.map(rgb) : [towards(hair, [0, 0, 0], 0.35), towards(hair, [1, 1, 1], 0.07)]));
    c = { shade: Float32Array.from(pairs.flatMap((p) => p[0])), light: Float32Array.from(pairs.flatMap((p) => p[1])), brow: Float32Array.from(towards(hair, [0.1, 0.07, 0.05], 0.4)) };
    of.set(look, c); return c;
  }

  // ---------- drawing ----------
  function create() {
    const cv = root.OffscreenCanvas ? new root.OffscreenCanvas(16, 16) : root.document.createElement('canvas'); let gl = null; let U = null; let alive = false;
    const bytes = (s, T) => new T(Uint8Array.from(root.atob(s), (c) => c.charCodeAt(0)).buffer);
    function setUp() {
      gl = gl || cv.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'high-performance' }); if (!gl) return false;
      const program = gl.createProgram();
      for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); }
      gl.linkProgram(program); if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
      gl.useProgram(program); U = {}; for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) { const { name } = gl.getActiveUniform(program, i); U[name.replace('[0]', '')] = gl.getUniformLocation(program, name); }
      const part = bytes(Mesh.part, Uint8Array); const ao = bytes(Mesh.ao, Uint8Array); const edge = bytes(Mesh.edge, Uint8Array); const more = new Uint8Array(Mesh.n * 4); for (let i = 0; i < Mesh.n; i++) { more[i * 4] = part[i]; more[i * 4 + 1] = ao[i]; more[i * 4 + 2] = edge[i]; }
      [[bytes(Mesh.pos, Int16Array), 3, gl.SHORT, true], [bytes(Mesh.nor, Int8Array), 3, gl.BYTE, true], [bytes(Mesh.bi, Uint8Array), 4, gl.UNSIGNED_BYTE, false], [bytes(Mesh.bw, Uint8Array), 4, gl.UNSIGNED_BYTE, true], [more, 4, gl.UNSIGNED_BYTE, false]].forEach(([data, n, type, scaled], i) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, type, scaled, 0, 0);
      });
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, bytes(Mesh.idx, Uint16Array), gl.STATIC_DRAW);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); letters(); const { fonts } = root.document; if (fonts && fonts.load) fonts.load('88px Anton').then(letters, () => {});
      gl.enable(gl.DEPTH_TEST); gl.enable(gl.SCISSOR_TEST); gl.cullFace(gl.FRONT); gl.clearColor(0, 0, 0, 0);
      return true;
    }
    function letters() {
      if (gl.isContextLost()) return;
      const c = root.document.createElement('canvas'); c.width = 640; c.height = 96; const g = c.getContext('2d'); g.font = '88px Anton, Impact, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff';
      for (let i = 0; i < 10; i++) g.fillText(String(i), i * 64 + 32, 50, 58);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.generateMipmap(gl.TEXTURE_2D);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    }
    cv.addEventListener('webglcontextlost', (e) => { e.preventDefault(); alive = false; }); cv.addEventListener('webglcontextrestored', () => { alive = setUp(); });
    alive = setUp(); if (!alive) return null;

    let cam = null; let dpr = 1; let cells = []; let sheet = null; let size = 1; const V = new Float32Array(16);
    const row = (i, x, y, z, w, J) => { V[i] = x; V[4 + i] = y; V[8 + i] = z; V[12 + i] = w - (x * (cam.px - J[0]) + y * (cam.py - J[1]) + z * (cam.pz - J[2])); };
    function one(c) {
      const { J, S, kit, o } = c; gl.uniform4fv(U.uBone, bones(J, S, o.face, o.down)); const y = cv.height - c.sy - c.ph; gl.viewport(c.sx, y, c.pw, c.ph); gl.scissor(c.sx, y, c.pw, c.ph);
      const ax = (2 * dpr * size) / c.pw; const ay = (2 * dpr * size) / c.ph; const { near, far } = c; const kx = ax * (cam.w / 2 - c.x) - 1; const ky = 1 - ay * (cam.h / 2 - c.y); const f = cam.f; const deep = (far + near) / (far - near);
      row(0, ax * f * cam.rx + kx * cam.fx, ax * f * cam.ry + kx * cam.fy, kx * cam.fz, 0, J); row(1, ay * f * cam.ux + ky * cam.fx, ay * f * cam.uy + ky * cam.fy, ay * f * cam.uz + ky * cam.fz, 0, J);
      row(2, deep * cam.fx, deep * cam.fy, deep * cam.fz, (-2 * far * near) / (far - near), J); row(3, cam.fx, cam.fy, cam.fz, 0, J); gl.uniformMatrix4fv(U.uView, false, V);
      const mid = (near + far) / 2; gl.uniform1f(U.uDeep, (S * near * far) / ((far - near) * mid * mid));
      const look = o.look; const { shade, light, brow } = dressed(kit, look); gl.uniform3fv(U.uShade, shade); gl.uniform3fv(U.uLight, light); gl.uniform3fv(U.uBrow, brow);
      const side = -(o.shade || 1) * 0.6; const lx = cam.ux * 0.52 + cam.rx * side - cam.fx * 0.62; const ly = cam.uy * 0.52 + cam.ry * side - cam.fy * 0.62; const lz = cam.uz * 0.52 - cam.fz * 0.62; const l = Math.hypot(lx, ly, lz);
      gl.uniform3f(U.uSun, lx / l, ly / l, lz / l); gl.uniform1f(U.uDim, o.dim ? 1 : 0); gl.uniform4f(U.uLook, 0, look.beard || 0, o.joy ? 1 : 0, kit.glove ? 1 : 0); gl.uniform2f(U.uKit, c.no > 0 ? c.no : 0, kit.band ? 1 : 0);
      const s = c.s * dpr * size; gl.uniform1f(U.uFine, Math.min(1, Math.max(0, (s - 38) / 30))); const body = Mesh.range.body; const hair = hairOf(look.cut);
      const shapes = () => { gl.drawElements(gl.TRIANGLES, body[1], gl.UNSIGNED_SHORT, body[0] * 2); if (hair) gl.drawElements(gl.TRIANGLES, hair[1], gl.UNSIGNED_SHORT, hair[0] * 2); };
      gl.uniform1i(U.uLine, 0); gl.uniform2f(U.uInk, 0, 0); gl.disable(gl.CULL_FACE); shapes();
      const ink = Math.max(0.75, 0.0125 * c.s) * dpr * size; gl.uniform1i(U.uLine, 1); gl.uniform2f(U.uInk, (2 * ink) / c.pw, (2 * ink) / c.ph); gl.enable(gl.CULL_FACE); shapes();
    }
    return {
      begin(c, d) { cam = c; dpr = d; cells = []; sheet = null; },
      add(J, S, kit, no, o) {
        let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; let s = 0; let near = Infinity; let far = 0;
        for (let j = 0; j < NJ; j++) {
          if (!cam.at(J[j * 3], J[j * 3 + 1], J[j * 3 + 2])) return null;
          const m = (j === HD ? 0.26 : j === SL || j === SL + 1 || j === HL || j === HL + 1 ? 0.17 : 0.13) * S * cam.S; s = Math.max(s, cam.S * S); near = Math.min(near, cam.Z); far = Math.max(far, cam.Z);
          x0 = Math.min(x0, cam.X - m); x1 = Math.max(x1, cam.X + m); y0 = Math.min(y0, cam.Y - m); y1 = Math.max(y1, cam.Y + m);
        }
        if (!(x1 >= 0 && x0 <= cam.w && y1 >= 0 && y0 <= cam.h)) return null;
        const x = Math.floor(x0 * dpr) / dpr; const y = Math.floor(y0 * dpr) / dpr;
        const cell = { x, y, w: Math.ceil((x1 - x) * dpr), h: Math.ceil((y1 - y) * dpr), s, near: Math.max(0.2, near - 0.6 * S), far: far + 0.6 * S, J, S, kit, no, o }; cells.push(cell); return cell;
      },
      render() {
        if (!alive || gl.isContextLost()) return false;
        if (!cells.length) return true;
        size = pack(cells); const high = Math.ceil(cells.reduce((m, c) => Math.max(m, c.sy + c.ph), 0) / 128) * 128;
        if (cv.width !== WIDE || cv.height < high) { cv.width = WIDE; cv.height = high; }
        gl.viewport(0, 0, cv.width, cv.height); gl.scissor(0, 0, cv.width, cv.height); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        for (const c of cells) one(c);
        sheet = cv.transferToImageBitmap ? cv.transferToImageBitmap() : cv;
        return true;
      },
      put(ctx, c) { ctx.drawImage(sheet, c.sx, c.sy, c.pw, c.ph, c.x, c.y, c.pw / (dpr * size), c.ph / (dpr * size)); },
      done() { if (sheet && sheet.close) sheet.close(); sheet = null; },
    };
  }
  let made; // one for the page: a browser allows only so many contexts
  function get() {
    if (made === undefined) { made = null; try { if (root.WebGL2RenderingContext) made = create(); } catch (err) { console.error('the men are drawn by hand', err); } }
    return made;
  }

  const api = { get, bones, pack, hairOf, WIDE, HIGH };
  if (isNode) module.exports = api;
  else View.Figure = api;
})(typeof window !== 'undefined' ? window : globalThis);
