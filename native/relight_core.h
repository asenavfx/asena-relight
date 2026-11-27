// Asena Relight: CPU port of web/relight-core.js (LIGHT_FS + POST_FS). Same math, so the After Effects
// effect renders the same image as the app. Header-only, no dependencies.
// Space: x in [0, aspect], y in [0, 1] (up), z toward the camera; depth pass (white = near) * depthScale = z.
#pragma once
#include <cmath>
#include <algorithm>
#include <cstdint>

namespace asena {

enum LightType { POINT = 0, SUN = 1, SPOT = 2, AREA = 3 };

struct LightIn {           // what the user edits (same units as the app's rig)
  bool on = true; int type = POINT;
  float x = 0.22f, y = 0.78f, z = 0.6f;          // normalised: x,y in [0,1] of the frame, z in frame heights
  float tx = 0.5f, ty = 0.5f, tz = 0.f;          // target (spot / area)
  float az = -35.f, el = 30.f;                   // sun direction, degrees
  float color[3] = {1, 1, 1}; float kelvin = 6500.f; float intensity = 2.f;
  float radius = 0.8f, cone = 28.f, softness = 0.35f, glow = 0.f; bool shadows = true;
};
struct Global {
  bool keepLook = true; float original = 1, ambient = 0; float ambientColor[3] = {1, 1, 1};
  float exposure = 0, contrast = 1, saturation = 1, depth = 0.25f, parallax = 0.06f, camYaw = 0, camPitch = 0;
  float normal = 1, rim = 1; bool shadows = true, useAlpha = true;
  float fog = 0, fogStart = 0.3f; float fogColor[3] = {0.106f, 0.141f, 0.2f};
};
// Pass planes, all w*h, row 0 = TOP of the image, values 0..1. rgb planes interleaved (3 floats/pixel).
struct Passes {
  int w = 0, h = 0;
  const float* src = nullptr;    // rgb
  const float* base = nullptr;   // rgb
  const float* nrm = nullptr;    // rgb (encoded 0.5 + 0.5n, OpenGL +Y up)
  const float* dep = nullptr;    // 1 ch
  const float* rough = nullptr, *spec = nullptr, *metal = nullptr, *alpha = nullptr; // 1 ch
};

inline float clampf(float v, float a, float b) { return v < a ? a : v > b ? b : v; }
inline float smoothstep(float e0, float e1, float x) { float t = clampf((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }

// Kelvin -> RGB multiplier (Tanner Helland fit), identical to the app.
inline void kelvinRGB(float k, float out[3]) {
  float t = k / 100.f, r, g, b;
  if (t <= 66) { r = 255; g = 99.47f * std::log(t) - 161.12f; b = t <= 19 ? 0 : 138.52f * std::log(t - 10) - 305.04f; }
  else { r = 329.7f * std::pow(t - 60, -0.1332f); g = 288.12f * std::pow(t - 60, -0.0755f); b = 255; }
  out[0] = clampf(r, 0, 255) / 255; out[1] = clampf(g, 0, 255) / 255; out[2] = clampf(b, 0, 255) / 255;
}

struct LightGPU { int type; float pos[3], col[3], radius, dir[3], coneCos, penCos; bool shadows; float glowUV[2], glowR, glowCol[3]; bool glows; };

inline LightGPU prepare(const LightIn& l, float aspect) {
  LightGPU g{};
  g.type = l.type;
  float k[3], w[3]; kelvinRGB(l.kelvin > 0 ? l.kelvin : 6500, k); kelvinRGB(6500, w);
  float rgb[3]; for (int i = 0; i < 3; i++) rgb[i] = l.color[i] * k[i] / w[i];
  for (int i = 0; i < 3; i++) g.col[i] = rgb[i] * l.intensity;
  g.radius = l.radius;
  g.pos[0] = l.x * aspect; g.pos[1] = l.y; g.pos[2] = l.z;
  if (l.type == SUN) {
    float az = l.az * 3.14159265f / 180, el = l.el * 3.14159265f / 180;
    g.dir[0] = std::sin(az) * std::cos(el); g.dir[1] = std::sin(el); g.dir[2] = std::cos(az) * std::cos(el);
  } else {
    float d[3] = {l.tx * aspect - g.pos[0], l.ty - g.pos[1], l.tz - g.pos[2]};
    float m = std::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]); if (m <= 0) m = 1;
    for (int i = 0; i < 3; i++) g.dir[i] = d[i] / m;
  }
  float cone = (l.cone > 0 ? l.cone : 30) * 3.14159265f / 180, soft = clampf(l.softness, 0, 1);
  g.coneCos = std::cos(cone); g.penCos = std::cos(cone * (1 - soft));
  g.shadows = l.shadows;
  g.glows = l.glow > 0 && l.type != SUN;
  g.glowUV[0] = l.x; g.glowUV[1] = l.y; g.glowR = 0.02f + l.glow * 0.12f;
  for (int i = 0; i < 3; i++) g.glowCol[i] = rgb[i] * l.intensity * l.glow * 0.5f;
  return g;
}

// Bilinear sample like a GL_LINEAR / CLAMP_TO_EDGE texture. (u, v) with v = 0 at the BOTTOM, as in the shader.
inline void sample(const float* p, int ch, int w, int h, float u, float v, float* out) {
  float fx = clampf(u * w - 0.5f, 0, (float)(w - 1)), fy = clampf((1 - v) * h - 0.5f, 0, (float)(h - 1));
  int x0 = (int)fx, y0 = (int)fy, x1 = std::min(x0 + 1, w - 1), y1 = std::min(y0 + 1, h - 1);
  float tx = fx - x0, ty = fy - y0;
  for (int c = 0; c < ch; c++) {
    float a = p[(y0 * w + x0) * ch + c], b = p[(y0 * w + x1) * ch + c], cc = p[(y1 * w + x0) * ch + c], d = p[(y1 * w + x1) * ch + c];
    out[c] = (a + (b - a) * tx) + ((cc + (d - cc) * tx) - (a + (b - a) * tx)) * ty;
  }
}
inline float s1(const float* p, const Passes& P, float u, float v) { float o; sample(p, 1, P.w, P.h, u, v, &o); return o; }
// bilinear(a) * bilinear(b) for two 1-channel planes (b may be null = 1), sharing the texel lookup.
inline float s2prod(const float* a, const float* b, const Passes& P, float u, float v) {
  const int w = P.w, h = P.h;
  float fx = clampf(u * w - 0.5f, 0, (float)(w - 1)), fy = clampf((1 - v) * h - 0.5f, 0, (float)(h - 1));
  int x0 = (int)fx, y0 = (int)fy, x1 = std::min(x0 + 1, w - 1), y1 = std::min(y0 + 1, h - 1);
  float tx = fx - x0, ty = fy - y0;
  size_t i00 = (size_t)y0 * w + x0, i01 = (size_t)y0 * w + x1, i10 = (size_t)y1 * w + x0, i11 = (size_t)y1 * w + x1;
  auto bl = [&](const float* p) { float t0 = p[i00] + (p[i01] - p[i00]) * tx, t1 = p[i10] + (p[i11] - p[i10]) * tx; return t0 + (t1 - t0) * ty; };
  return bl(a) * (b ? bl(b) : 1.f);
}

// Renders rows [y0, y1) of the output (row 0 = top) as straight-alpha RGBA floats.
inline void render(const Passes& P, const Global& G, const LightGPU* L, int n, float* out, int y0, int y1) {
  const float aspect = (float)P.w / P.h, expo = std::pow(2.f, G.exposure);
  for (int y = y0; y < y1; y++) for (int x = 0; x < P.w; x++) {
    float* o = out + ((size_t)y * P.w + x) * 4;
    float vu = (x + 0.5f) / P.w, vv = 1 - (y + 0.5f) / P.h;               // shader vUv
    // depth-aware parallax (fixed point, 10 iterations)
    float ox = G.camYaw * G.parallax, oy = G.camPitch * G.parallax, su = vu, sv = vv;
    if (ox != 0 || oy != 0) for (int i = 0; i < 10; i++) { float dd = s1(P.dep, P, su, sv) - 0.5f; su = vu - ox * dd; sv = vv - oy * dd; }
    float u = su, v = sv;
    // matte tightened so its faint background values (auto-matte noise) get no light at all: no spill behind the subject
    float alpha = G.useAlpha && P.alpha ? smoothstep(0.25f, 0.75f, s1(P.alpha, P, u, v)) : 1.f;
    float col[3] = {0, 0, 0};
    if (alpha < 0.002f) alpha = 0;
    else {
    float src[3], base[3], nn[3]; sample(P.src, 3, P.w, P.h, u, v, src); sample(P.base, 3, P.w, P.h, u, v, base); sample(P.nrm, 3, P.w, P.h, u, v, nn);
    float n0 = (nn[0] * 2 - 1) * G.normal, n1 = (nn[1] * 2 - 1) * G.normal, n2 = std::max(nn[2] * 2 - 1, 0.05f);
    float nm = std::sqrt(n0 * n0 + n1 * n1 + n2 * n2); n0 /= nm; n1 /= nm; n2 /= nm;
    float rough = clampf(P.rough ? s1(P.rough, P, u, v) : 0.8f, 0.05f, 1), spec = P.spec ? s1(P.spec, P, u, v) : 0.5f, metal = P.metal ? s1(P.metal, P, u, v) : 0;
    float dep = s1(P.dep, P, u, v);
    float Pp[3] = {u * aspect, v, dep * G.depth};
    const float* alb = G.keepLook ? src : base;
    float F0[3]; for (int i = 0; i < 3; i++) F0[i] = 0.08f * spec + (alb[i] - 0.08f * spec) * metal;
    float diff[3] = {0, 0, 0}, sp[3] = {0, 0, 0};
    for (int li = 0; li < n; li++) {
      const LightGPU& l = L[li];
      float Ld[3], att = 1, dist = 2;
      if (l.type == SUN) { Ld[0] = l.dir[0]; Ld[1] = l.dir[1]; Ld[2] = l.dir[2]; float m = std::sqrt(Ld[0] * Ld[0] + Ld[1] * Ld[1] + Ld[2] * Ld[2]); for (int i = 0; i < 3; i++) Ld[i] /= m; }
      else {
        float d[3] = {l.pos[0] - Pp[0], l.pos[1] - Pp[1], l.pos[2] - Pp[2]};
        dist = std::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]); float m = std::max(dist, 1e-4f);
        for (int i = 0; i < 3; i++) Ld[i] = d[i] / m;
        float r = std::max(l.radius, 0.01f);
        att = 1.f / (1.f + (dist * dist) / (r * r));
        float dm = std::sqrt(l.dir[0] * l.dir[0] + l.dir[1] * l.dir[1] + l.dir[2] * l.dir[2]);
        float cd = -(Ld[0] * l.dir[0] + Ld[1] * l.dir[1] + Ld[2] * l.dir[2]) / dm;
        if (l.type == SPOT) att *= smoothstep(l.coneCos, l.penCos, cd);
        if (l.type == AREA) att *= clampf(cd * 1.5f + 0.2f, 0, 1);
      }
      if (att <= 0) continue;
      float ndl = n0 * Ld[0] + n1 * Ld[1] + n2 * Ld[2];
      ndl = l.type == AREA ? clampf((ndl + 0.4f) / 1.4f, 0, 1) : std::max(ndl, 0.f);
      float rim = 0;
      if (Ld[2] < 0) { // lights behind the subject wrap around its silhouette
        float a1 = std::sqrt((n0 + 1e-4f) * (n0 + 1e-4f) + (n1 + 1e-4f) * (n1 + 1e-4f)), a2 = std::sqrt((Ld[0] + 1e-4f) * (Ld[0] + 1e-4f) + (Ld[1] + 1e-4f) * (Ld[1] + 1e-4f));
        float dd = ((n0 + 1e-4f) * (Ld[0] + 1e-4f) + (n1 + 1e-4f) * (Ld[1] + 1e-4f)) / (a1 * a2);
        rim = std::pow(clampf(1 - n2, 0, 1), 1.2f) * std::max(dd, 0.f) * (-Ld[2]) * G.rim;
      }
      float sh = 1;
      // screen-space shadow march, 24 steps like the shader. Skipped where the light adds nothing (back-facing),
      // and stopped once the ray is above the tallest possible surface or the shadow is already at its darkest:
      // both give exactly the shader's result.
      if (l.shadows && G.shadows && (ndl > 0 || rim > 0)) {
        const float span = std::min(dist, 0.6f), top = G.depth + 0.004f;
        for (int i = 1; i <= 24; i++) {
          float t = (float)i / 24 * span;
          float q[3] = {Pp[0] + Ld[0] * t, Pp[1] + Ld[1] * t, Pp[2] + Ld[2] * t};
          if (Ld[2] >= 0 && q[2] > top) break;
          float qu = q[0] / aspect, qv = q[1];
          if (qu < 0 || qu > 1 || qv < 0 || qv > 1) break;
          float hh = s2prod(P.dep, P.alpha, P, qu, qv) * G.depth;
          // contact shadows only for small gaps: a subject far in front of the background must not shadow it (same as the app)
          const float gap = hh - q[2], reach = 1 - smoothstep(G.depth * 0.06f, G.depth * 0.2f, hh - Pp[2]); // from the receiving surface: no banding
          if (gap > 0.004f) { sh = std::min(sh, 1 - clampf(gap * 40, 0, 1) * 0.85f * reach); if (sh <= 0.15f) break; }
        }
      }
      float c[3] = {l.col[0] * att * sh, l.col[1] * att * sh, l.col[2] * att * sh};
      for (int i = 0; i < 3; i++) diff[i] += c[i] * (ndl + rim);
      float H[3] = {Ld[0], Ld[1], Ld[2] + 1}; float hm = std::sqrt(H[0] * H[0] + H[1] * H[1] + H[2] * H[2]); for (int i = 0; i < 3; i++) H[i] /= hm;
      float fres = std::pow(1 - std::max(H[2], 0.f), 5.f);
      float a = rough * rough, a2 = a * a, nh = std::max(n0 * H[0] + n1 * H[1] + n2 * H[2], 0.f), kk = nh * nh * (a2 - 1) + 1;
      float ggx = a2 / (3.14159f * kk * kk);
      for (int i = 0; i < 3; i++) sp[i] += c[i] * ndl * (F0[i] + (1 - F0[i]) * fres) * ggx * 0.25f;
    }
    for (int i = 0; i < 3; i++) {
      float amb = G.ambientColor[i] * G.ambient;
      col[i] = G.keepLook ? src[i] * (G.original + amb + diff[i] * (1 - metal)) + sp[i]
                          : base[i] * (amb + diff[i]) * (1 - metal) + sp[i];
    }
    }
    // The app keeps the lit image in an 8-bit premultiplied buffer between its two passes: same clamp + rounding here.
    auto q8 = [](float x) { return std::round(clampf(x, 0, 1) * 255) / 255; };
    float a8 = q8(alpha);
    for (int i = 0; i < 3; i++) { float pm = q8(col[i] * alpha); col[i] = a8 > 0 ? pm / a8 : 0; }
    alpha = a8;
    // post: exposure, saturation, contrast, depth fog, light glow (POST_FS without depth of field)
    for (int i = 0; i < 3; i++) col[i] *= expo;
    float lum = 0.2126f * col[0] + 0.7152f * col[1] + 0.0722f * col[2];
    for (int i = 0; i < 3; i++) { col[i] = lum + (col[i] - lum) * G.saturation; col[i] = (col[i] - 0.5f) * G.contrast + 0.5f; }
    if (G.fog > 0) { float f = clampf(G.fog * smoothstep(G.fogStart, 1, 1 - s1(P.dep, P, vu, vv)), 0, 1); for (int i = 0; i < 3; i++) col[i] += (G.fogColor[i] - col[i]) * f; }
    float glow[3] = {0, 0, 0};
    for (int li = 0; li < n; li++) if (L[li].glows) {
      float dx = (vu - L[li].glowUV[0]) * aspect, dy = vv - L[li].glowUV[1], r = std::max(L[li].glowR * L[li].glowR, 1e-5f), e = std::exp(-(dx * dx + dy * dy) / r);
      for (int i = 0; i < 3; i++) glow[i] += L[li].glowCol[i] * e;
    }
    float ga = clampf((glow[0] + glow[1] + glow[2]) * 0.33f, 0, 1), outA = std::max(alpha, ga);
    outA = q8(outA);
    for (int i = 0; i < 3; i++) { float pm = q8(col[i] * alpha + glow[i]); o[i] = outA > 0 ? std::min(1.f, pm / outA) : 0; }
    o[3] = outA;
  }
}

} // namespace asena
