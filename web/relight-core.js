// Asena Relight renderer (WebGL2), shared by the desktop app and the After Effects panel.
// World space: x in [0, aspect], y in [0, 1] (up), z toward the camera. Depth pass (white = near) * depthScale = z.
// Pipeline: pass 1 relight -> FBO, pass 2 post (fog, depth of field, light glow) -> FBO, then either a
// straight blit (camera view) or a displaced mesh seen through an orbit camera (3D view).
(function (global) {
  const PASSES = ['source', 'basecolor', 'normal', 'depth', 'roughness', 'specular', 'metallic', 'alpha'];
  const MAX_LIGHTS = 8;
  const TYPES = { point: 0, sun: 1, spot: 2, area: 3 };
  const MESH = 256; // 3D view grid resolution

  const QUAD_VS = `#version 300 es
  in vec2 p; out vec2 vUv;
  void main(){ vUv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

  const LIGHT_FS = `#version 300 es
  precision highp float;
  in vec2 vUv; out vec4 o;
  uniform sampler2D tSrc, tBase, tNrm, tDep, tRough, tSpec, tMetal, tAlpha;
  uniform float aspect, depthScale, parallax, keepLook, orig, ambient, normalStr, shadows, useAlpha, rimStr;
  uniform vec3 ambientCol;
  uniform vec2 cam;
  uniform int count, viewPass;
  uniform vec4 lPos[${MAX_LIGHTS}];   // xyz, type
  uniform vec4 lCol[${MAX_LIGHTS}];   // rgb * intensity, falloff radius
  uniform vec4 lDir[${MAX_LIGHTS}];   // sun: toward light; spot/area: light -> target. w: cone cos
  uniform vec4 lEx[${MAX_LIGHTS}];    // x: penumbra cos (spot), y: shadow on

  float dep(vec2 uv){ return texture(tDep, uv).r; }
  vec2 parallaxUv(vec2 uv){
    vec2 off = cam * parallax, s = uv;
    for (int i = 0; i < 10; i++) s = uv - off * (dep(s) - 0.5);
    return s;
  }
  float shadowAt(vec3 P, vec3 L, float dist){
    if (shadows < 0.5) return 1.0;
    float vis = 1.0;
    for (int i = 1; i <= 24; i++) {
      float t = float(i) / 24.0 * min(dist, 0.6);
      vec3 q = P + L * t;
      vec2 uv = vec2(q.x / aspect, q.y);
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
      float h = dep(uv) * depthScale * texture(tAlpha, uv).r;
      if (h > q.z + 0.004) vis = min(vis, 1.0 - clamp((h - q.z) * 40.0, 0.0, 1.0) * 0.85);
    }
    return vis;
  }
  float ggx(vec3 n, vec3 h, float r){
    float a = r * r, a2 = a * a, d = max(dot(n, h), 0.0);
    float k = d * d * (a2 - 1.0) + 1.0;
    return a2 / (3.14159 * k * k);
  }
  void main(){
    vec2 uv = parallaxUv(vUv);
    if (viewPass > 0) {
      vec3 t = viewPass == 1 ? texture(tSrc, uv).rgb : viewPass == 2 ? texture(tBase, uv).rgb
        : viewPass == 3 ? texture(tNrm, uv).rgb : viewPass == 4 ? texture(tDep, uv).rrr
        : viewPass == 5 ? texture(tRough, uv).rrr : viewPass == 6 ? texture(tSpec, uv).rrr
        : viewPass == 7 ? texture(tMetal, uv).rrr : texture(tAlpha, uv).rrr;
      o = vec4(t, 1.0); return;
    }
    vec4 src = texture(tSrc, uv);
    // matte tightened so its faint background values (auto-matte noise) get no light at all: no spill behind the subject
    float alpha = useAlpha > 0.5 ? smoothstep(0.25, 0.75, texture(tAlpha, uv).r) : 1.0;
    if (alpha < 0.002) { o = vec4(0.0); return; }
    vec3 base = texture(tBase, uv).rgb;
    vec3 n = texture(tNrm, uv).rgb * 2.0 - 1.0;
    n = normalize(vec3(n.xy * normalStr, max(n.z, 0.05)));
    float rough = clamp(texture(tRough, uv).r, 0.05, 1.0);
    float spec = texture(tSpec, uv).r, metal = texture(tMetal, uv).r;
    vec3 P = vec3(uv.x * aspect, uv.y, dep(uv) * depthScale);
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 albedo = keepLook > 0.5 ? src.rgb : base;
    vec3 F0 = mix(vec3(0.08 * spec), albedo, metal);
    vec3 diff = vec3(0.0), sp = vec3(0.0);
    for (int i = 0; i < ${MAX_LIGHTS}; i++) {
      if (i >= count) break;
      int type = int(lPos[i].w);
      vec3 L; float att = 1.0, dist = 2.0;
      if (type == 1) L = normalize(lDir[i].xyz);
      else {
        vec3 d = lPos[i].xyz - P; dist = length(d); L = d / max(dist, 1e-4);
        float r = max(lCol[i].w, 0.01);
        att = 1.0 / (1.0 + (dist * dist) / (r * r));
        if (type == 2) att *= smoothstep(lDir[i].w, lEx[i].x, dot(-L, normalize(lDir[i].xyz)));
        if (type == 3) att *= clamp(dot(-L, normalize(lDir[i].xyz)) * 1.5 + 0.2, 0.0, 1.0);
      }
      if (att <= 0.0) continue;
      float ndl = type == 3 ? clamp((dot(n, L) + 0.4) / 1.4, 0.0, 1.0) : max(dot(n, L), 0.0);
      // lights behind the subject wrap around its silhouette (rim light)
      float rim = L.z < 0.0 ? pow(clamp(1.0 - n.z, 0.0, 1.0), 1.2)
        * max(dot(normalize(n.xy + 1e-4), normalize(L.xy + 1e-4)), 0.0) * (-L.z) * rimStr : 0.0;
      float sh = lEx[i].y > 0.5 ? shadowAt(P, L, dist) : 1.0;
      vec3 c = lCol[i].rgb * att * sh;
      diff += c * (ndl + rim);
      vec3 H = normalize(L + V);
      vec3 F = F0 + (1.0 - F0) * pow(1.0 - max(dot(H, V), 0.0), 5.0);
      sp += c * ndl * F * ggx(n, H, rough) * 0.25;
    }
    vec3 col;
    if (keepLook > 0.5) col = src.rgb * (orig + ambientCol * ambient + diff * (1.0 - metal)) + sp;
    else col = base * (ambientCol * ambient + diff) * (1.0 - metal) + sp;
    o = vec4(col * alpha, alpha);
  }`;

  const POST_FS = `#version 300 es
  precision highp float;
  in vec2 vUv; out vec4 o;
  uniform sampler2D tLit, tDep;
  uniform float aspect, exposure, fogAmt, fogStart, dofAmt, focus, contrast, saturation, enabled;
  uniform vec3 fogCol;
  uniform int glowCount;
  uniform vec4 glowPos[${MAX_LIGHTS}]; // uv.xy, radius, 0
  uniform vec4 glowCol[${MAX_LIGHTS}];
  void main(){
    vec4 c = texture(tLit, vUv);
    if (enabled < 0.5) { o = c; return; }
    float d = texture(tDep, vUv).r;
    if (dofAmt > 0.0) { // gather blur scaled by distance from the focus plane
      float r = abs(d - focus) * dofAmt * 0.008;
      vec4 acc = c; float wsum = 1.0;
      for (int i = 0; i < 24; i++) {
        float a = float(i) * 2.39996, rr = sqrt(float(i) / 24.0) * r;
        vec2 uv = vUv + vec2(cos(a) / aspect, sin(a)) * rr;
        float w = 1.0 - smoothstep(0.0, r + 1e-4, abs(texture(tDep, uv).r - focus) * dofAmt * 0.008 - rr * 0.5);
        acc += texture(tLit, uv) * w; wsum += w;
      }
      c = acc / wsum;
    }
    vec3 rgb = c.a > 0.0 ? c.rgb / c.a : vec3(0.0);
    rgb *= exposure;
    float lum = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3(lum), rgb, saturation);
    rgb = (rgb - 0.5) * contrast + 0.5;
    if (fogAmt > 0.0) rgb = mix(rgb, fogCol, clamp(fogAmt * smoothstep(fogStart, 1.0, 1.0 - d), 0.0, 1.0));
    vec3 glow = vec3(0.0);
    for (int i = 0; i < ${MAX_LIGHTS}; i++) {
      if (i >= glowCount) break;
      vec2 dd = (vUv - glowPos[i].xy) * vec2(aspect, 1.0);
      glow += glowCol[i].rgb * exp(-dot(dd, dd) / max(glowPos[i].z * glowPos[i].z, 1e-5));
    }
    float a = max(c.a, clamp(dot(glow, vec3(0.33)), 0.0, 1.0));
    o = vec4(clamp(rgb * c.a + glow, 0.0, 1.0), a);
  }`;

  const BLIT_FS = `#version 300 es
  precision highp float;
  in vec2 vUv; out vec4 o;
  uniform sampler2D tImg;
  void main(){ o = texture(tImg, vUv); }`;

  const MESH_VS = `#version 300 es
  in vec2 uv; out vec2 vUv;
  uniform mat4 mvp; uniform sampler2D tDep, tAlpha; uniform float aspect, depthScale, useAlpha;
  void main(){
    vUv = uv;
    float a = useAlpha > 0.5 ? texture(tAlpha, uv).r : 1.0;
    float z = texture(tDep, uv).r * depthScale * step(0.05, a);
    gl_Position = mvp * vec4(uv.x * aspect, uv.y, z, 1.0);
  }`;
  const MESH_FS = `#version 300 es
  precision highp float;
  in vec2 vUv; out vec4 o;
  uniform sampler2D tImg, tAlpha; uniform float useAlpha;
  void main(){
    vec4 c = texture(tImg, vUv);
    float a = useAlpha > 0.5 ? texture(tAlpha, vUv).r : 1.0;
    if (a < 0.05) discard;
    o = vec4(c.a > 0.0 ? c.rgb / c.a : c.rgb, 1.0);
  }`;

  // ---------------------------------------------------------------- math
  const M = {
    persp(fovy, asp, n, f) {
      const t = 1 / Math.tan(fovy / 2), nf = 1 / (n - f);
      return [t / asp, 0, 0, 0, 0, t, 0, 0, 0, 0, (f + n) * nf, -1, 0, 0, 2 * f * n * nf, 0];
    },
    lookAt(e, c, up) {
      let zx = e[0] - c[0], zy = e[1] - c[1], zz = e[2] - c[2]; let l = Math.hypot(zx, zy, zz); zx /= l; zy /= l; zz /= l;
      let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx; l = Math.hypot(xx, xy, xz); xx /= l; xy /= l; xz /= l;
      const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
      return [xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
        -(xx * e[0] + xy * e[1] + xz * e[2]), -(yx * e[0] + yy * e[1] + yz * e[2]), -(zx * e[0] + zy * e[1] + zz * e[2]), 1];
    },
    mul(a, b) {
      const o = new Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
        let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
      return o;
    },
  };

  // Orbit camera for the 3D view. view = { yaw, pitch, dist, target:[x,y,z] }
  function viewMatrix(view, asp) {
    const cp = Math.cos(view.pitch), eye = [
      view.target[0] + view.dist * Math.sin(view.yaw) * cp,
      view.target[1] + view.dist * Math.sin(view.pitch),
      view.target[2] + view.dist * Math.cos(view.yaw) * cp];
    return { mvp: M.mul(M.persp(0.75, asp, 0.01, 50), M.lookAt(eye, view.target, [0, 1, 0])), eye };
  }
  // world -> canvas pixel (or null if behind the camera)
  function project(mvp, p, w, h) {
    const x = mvp[0] * p[0] + mvp[4] * p[1] + mvp[8] * p[2] + mvp[12];
    const y = mvp[1] * p[0] + mvp[5] * p[1] + mvp[9] * p[2] + mvp[13];
    const ww = mvp[3] * p[0] + mvp[7] * p[1] + mvp[11] * p[2] + mvp[15];
    if (ww <= 1e-4) return null;
    return [(x / ww * 0.5 + 0.5) * w, (1 - (y / ww * 0.5 + 0.5)) * h, ww];
  }

  // Kelvin -> linear-ish RGB multiplier (Tanner Helland fit), normalised so 6500 K ~ white.
  function kelvinRGB(k) {
    const t = k / 100;
    let r, g, b;
    if (t <= 66) { r = 255; g = 99.47 * Math.log(t) - 161.12; b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04; }
    else { r = 329.7 * Math.pow(t - 60, -0.1332); g = 288.12 * Math.pow(t - 60, -0.0755); b = 255; }
    const c = v => Math.min(255, Math.max(0, v)) / 255;
    return [c(r), c(g), c(b)];
  }
  function hexToRgb(h) {
    const n = parseInt((h || '#ffffff').slice(1), 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
  }
  function lightRGB(l) {
    const c = hexToRgb(l.color), k = kelvinRGB(l.kelvin || 6500), w = kelvinRGB(6500);
    return [c[0] * k[0] / w[0], c[1] * k[1] / w[1], c[2] * k[2] / w[2]];
  }
  // World-space light data shared by the shader and the gizmos.
  function lightWorld(l, aspect) {
    const pos = [l.x * aspect, l.y, l.z];
    const tgt = [(l.tx === undefined ? 0.5 : l.tx) * aspect, l.ty === undefined ? 0.5 : l.ty, l.tz || 0];
    let dir;
    if (l.type === 'sun') { // direction toward the light from azimuth/elevation (degrees). az 0 = from camera
      const az = (l.az || 0) * Math.PI / 180, el = (l.el || 0) * Math.PI / 180;
      dir = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
    } else {
      dir = [tgt[0] - pos[0], tgt[1] - pos[1], tgt[2] - pos[2]];
      const m = Math.hypot(dir[0], dir[1], dir[2]) || 1; dir = [dir[0] / m, dir[1] / m, dir[2] / m];
    }
    return { pos, tgt, dir };
  }

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function program(gl, vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const cache = {};
    return { p, u: n => (n in cache ? cache[n] : (cache[n] = gl.getUniformLocation(p, n))) };
  }

  class Relighter {
    constructor(canvas) {
      const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true, alpha: true, antialias: true });
      if (!gl) throw new Error('WebGL2 not available');
      this.gl = gl; this.canvas = canvas;
      this.light = program(gl, QUAD_VS, LIGHT_FS);
      this.post = program(gl, QUAD_VS, POST_FS);
      this.blit = program(gl, QUAD_VS, BLIT_FS);
      this.mesh = program(gl, MESH_VS, MESH_FS);
      this.quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      // 3D view grid
      const uv = [], idx = [];
      for (let y = 0; y <= MESH; y++) for (let x = 0; x <= MESH; x++) uv.push(x / MESH, y / MESH);
      for (let y = 0; y < MESH; y++) for (let x = 0; x < MESH; x++) {
        const i = y * (MESH + 1) + x;
        idx.push(i, i + 1, i + MESH + 1, i + 1, i + MESH + 2, i + MESH + 1);
      }
      this.meshUv = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.meshUv); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uv), gl.STATIC_DRAW);
      this.meshIdx = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.meshIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
      this.meshCount = idx.length;
      this.tex = PASSES.map(() => this._tex());
      this.fbo = [this._fbo(), this._fbo()];
      this.size = [0, 0];
    }
    _tex() {
      const gl = this.gl, t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]
        .forEach(([k, v]) => gl.texParameteri(gl.TEXTURE_2D, k, v));
      return t;
    }
    _fbo() { const gl = this.gl; return { fb: gl.createFramebuffer(), tex: this._tex() }; }
    _resize(w, h) {
      if (this.size[0] === w && this.size[1] === h) return;
      const gl = this.gl;
      this.fbo.forEach(f => {
        gl.bindTexture(gl.TEXTURE_2D, f.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, f.tex, 0);
      });
      this.size = [w, h];
    }
    _bind(prog, names, texs) {
      const gl = this.gl;
      gl.useProgram(prog.p);
      names.forEach((n, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, texs[i]); gl.uniform1i(prog.u(n), i); });
    }
    _quad(prog) {
      const gl = this.gl, loc = gl.getAttribLocation(prog.p, 'p');
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // images: { pass: ImageBitmap } decoded bottom-up (imageOrientation: 'flipY'), so uv.y = 0 is the bottom.
    setFrame(images) {
      const gl = this.gl;
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      PASSES.forEach((p, i) => {
        if (!images[p]) return;
        gl.bindTexture(gl.TEXTURE_2D, this.tex[i]);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, images[p]);
      });
    }

    // Render the shot at w x h into the post FBO. rig = evaluated (already animated) rig.
    renderShot(rig, w, h, viewPass) {
      const gl = this.gl, g = rig.global, aspect = w / h;
      this._resize(w, h);
      gl.disable(gl.DEPTH_TEST);
      // pass 1: relight
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[0].fb);
      gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      const L = this.light, u = L.u;
      this._bind(L, ['tSrc', 'tBase', 'tNrm', 'tDep', 'tRough', 'tSpec', 'tMetal', 'tAlpha'], this.tex);
      gl.uniform1i(u('viewPass'), viewPass || 0);
      gl.uniform1f(u('aspect'), aspect);
      gl.uniform1f(u('depthScale'), g.depth);
      gl.uniform1f(u('parallax'), g.parallax);
      gl.uniform2f(u('cam'), g.camYaw, g.camPitch);
      gl.uniform1f(u('keepLook'), g.keepLook ? 1 : 0);
      gl.uniform1f(u('orig'), g.original);
      gl.uniform1f(u('ambient'), g.ambient);
      gl.uniform3fv(u('ambientCol'), hexToRgb(g.ambientColor || '#ffffff'));
      gl.uniform1f(u('normalStr'), g.normal);
      gl.uniform1f(u('shadows'), g.shadows ? 1 : 0);
      gl.uniform1f(u('useAlpha'), g.useAlpha ? 1 : 0);
      gl.uniform1f(u('rimStr'), g.rim === undefined ? 1 : g.rim);
      const ls = rig.lights.filter(l => l.on !== false).slice(0, MAX_LIGHTS);
      const pos = new Float32Array(MAX_LIGHTS * 4), col = new Float32Array(MAX_LIGHTS * 4), dir = new Float32Array(MAX_LIGHTS * 4), ex = new Float32Array(MAX_LIGHTS * 4);
      const glowPos = new Float32Array(MAX_LIGHTS * 4), glowCol = new Float32Array(MAX_LIGHTS * 4);
      let glows = 0;
      ls.forEach((l, i) => {
        const wl = lightWorld(l, aspect), c = lightRGB(l), I = l.intensity;
        pos.set([wl.pos[0], wl.pos[1], wl.pos[2], TYPES[l.type] || 0], i * 4);
        col.set([c[0] * I, c[1] * I, c[2] * I, l.radius], i * 4);
        const cone = (l.cone || 30) * Math.PI / 180, soft = Math.max(0, Math.min(1, l.softness === undefined ? 0.3 : l.softness));
        dir.set([wl.dir[0], wl.dir[1], wl.dir[2], Math.cos(cone)], i * 4);
        ex.set([Math.cos(cone * (1 - soft)), l.shadows === false ? 0 : 1, 0, 0], i * 4);
        if (l.glow > 0 && l.type !== 'sun') {
          glowPos.set([l.x, l.y, 0.02 + l.glow * 0.12, 0], glows * 4);
          glowCol.set([c[0] * I * l.glow * 0.5, c[1] * I * l.glow * 0.5, c[2] * I * l.glow * 0.5, 0], glows * 4);
          glows++;
        }
      });
      gl.uniform1i(u('count'), ls.length);
      gl.uniform4fv(u('lPos'), pos); gl.uniform4fv(u('lCol'), col); gl.uniform4fv(u('lDir'), dir); gl.uniform4fv(u('lEx'), ex);
      this._quad(L);
      // pass 2: post
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[1].fb);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const P = this.post, pu = P.u;
      this._bind(P, ['tLit', 'tDep'], [this.fbo[0].tex, this.tex[3]]);
      gl.uniform1f(pu('enabled'), viewPass ? 0 : 1);
      gl.uniform1f(pu('aspect'), aspect);
      gl.uniform1f(pu('exposure'), Math.pow(2, g.exposure));
      gl.uniform1f(pu('contrast'), g.contrast === undefined ? 1 : g.contrast);
      gl.uniform1f(pu('saturation'), g.saturation === undefined ? 1 : g.saturation);
      gl.uniform1f(pu('fogAmt'), g.fog || 0);
      gl.uniform1f(pu('fogStart'), g.fogStart === undefined ? 0.3 : g.fogStart);
      gl.uniform3fv(pu('fogCol'), hexToRgb(g.fogColor || '#1b2433'));
      gl.uniform1f(pu('dofAmt'), g.dof || 0);
      gl.uniform1f(pu('focus'), g.focus === undefined ? 0.8 : g.focus);
      gl.uniform1i(pu('glowCount'), glows);
      gl.uniform4fv(pu('glowPos'), glowPos); gl.uniform4fv(pu('glowCol'), glowCol);
      this._quad(P);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // Camera view: blit the shot to the canvas.
    present(cw, ch) {
      const gl = this.gl;
      this._canvas(cw, ch);
      this._bind(this.blit, ['tImg'], [this.fbo[1].tex]);
      this._quad(this.blit);
    }

    // 3D view: the shot as a depth-displaced mesh. Returns the mvp for gizmo projection.
    present3D(rig, cw, ch, view) {
      const gl = this.gl, aspect = this.size[0] / this.size[1];
      this._canvas(cw, ch);
      const vm = viewMatrix(view, cw / ch);
      gl.enable(gl.DEPTH_TEST); gl.clear(gl.DEPTH_BUFFER_BIT);
      const Mh = this.mesh, u = Mh.u;
      this._bind(Mh, ['tImg', 'tDep', 'tAlpha'], [this.fbo[1].tex, this.tex[3], this.tex[7]]);
      gl.uniformMatrix4fv(u('mvp'), false, new Float32Array(vm.mvp));
      gl.uniform1f(u('aspect'), aspect);
      gl.uniform1f(u('depthScale'), Math.max(rig.global.depth, 0.02));
      gl.uniform1f(u('useAlpha'), rig.global.useAlpha ? 1 : 0);
      const loc = gl.getAttribLocation(Mh.p, 'uv');
      gl.bindBuffer(gl.ARRAY_BUFFER, this.meshUv); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.meshIdx);
      gl.drawElements(gl.TRIANGLES, this.meshCount, gl.UNSIGNED_INT, 0);
      gl.disable(gl.DEPTH_TEST);
      return vm.mvp;
    }

    _canvas(cw, ch) {
      const gl = this.gl;
      if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, cw, ch); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    }

    readPixels() { // RGBA, top-down, straight alpha (for ffmpeg)
      const gl = this.gl, [width, height] = this.size, px = new Uint8Array(width * height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[1].fb);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const out = new Uint8Array(px.length), row = width * 4;
      for (let y = 0; y < height; y++) {
        const s = (height - 1 - y) * row, d = y * row;
        for (let x = 0; x < row; x += 4) {
          const a = px[s + x + 3], k = a ? 255 / a : 0;
          out[d + x] = Math.min(255, px[s + x] * k); out[d + x + 1] = Math.min(255, px[s + x + 1] * k);
          out[d + x + 2] = Math.min(255, px[s + x + 2] * k); out[d + x + 3] = a;
        }
      }
      return out;
    }
  }

  const defaultRig = () => ({
    global: { keepLook: true, original: 1, ambient: 0, ambientColor: '#ffffff', exposure: 0, contrast: 1, saturation: 1,
      depth: 0.25, parallax: 0.06, camYaw: 0, camPitch: 0, normal: 1, rim: 1, shadows: true, useAlpha: true,
      fog: 0, fogStart: 0.3, fogColor: '#1b2433', dof: 0, focus: 0.8 },
    lights: [],
  });

  global.PassGenRelight = { Relighter, PASSES, defaultRig, TYPES, lightWorld, lightRGB, kelvinRGB, project, viewMatrix, MAX_LIGHTS };
})(typeof window !== 'undefined' ? window : globalThis);
