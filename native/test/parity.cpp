#include <chrono>
// Parity check: renders frame 1 of a pass folder with relight_core.h and compares it to the app's own render.
// usage: parity <passdir> <rig.txt> <ref.rgba> <out.png>
#define STB_IMAGE_IMPLEMENTATION
#define STB_IMAGE_WRITE_IMPLEMENTATION
#include "../third_party/stb_image.h"
#include "../third_party/stb_image_write.h"
#include "../relight_core.h"
#include <cstdio>
#include <string>
#include <vector>
#include <thread>

static std::vector<float> load(const std::string& path, int ch, int& w, int& h) {
  int n; unsigned char* p = stbi_load(path.c_str(), &w, &h, &n, ch);
  if (!p) { fprintf(stderr, "cannot read %s\n", path.c_str()); exit(2); }
  std::vector<float> v((size_t)w * h * ch); for (size_t i = 0; i < v.size(); i++) v[i] = p[i] / 255.f;
  stbi_image_free(p); return v;
}

int main(int argc, char** argv) {
  if (argc < 5) { fprintf(stderr, "usage: parity <passdir> <rig.txt> <ref.rgba> <out.png>\n"); return 2; }
  std::string d = argv[1]; int w, h;
  auto src = load(d + "/source/source_00001.png", 3, w, h), base = load(d + "/basecolor/basecolor_00001.png", 3, w, h),
       nrm = load(d + "/normal/normal_00001.png", 3, w, h), dep = load(d + "/depth/depth_00001.png", 1, w, h),
       rough = load(d + "/roughness/roughness_00001.png", 1, w, h), spec = load(d + "/specular/specular_00001.png", 1, w, h),
       metal = load(d + "/metallic/metallic_00001.png", 1, w, h), alpha = load(d + "/alpha/alpha_00001.png", 1, w, h);
  asena::Passes P; P.w = w; P.h = h; P.src = src.data(); P.base = base.data(); P.nrm = nrm.data(); P.dep = dep.data();
  P.rough = rough.data(); P.spec = spec.data(); P.metal = metal.data(); P.alpha = alpha.data();

  asena::Global G; std::vector<asena::LightIn> ls;
  FILE* f = fopen(argv[2], "r"); char tag;
  while (fscanf(f, " %c", &tag) == 1) {
    if (tag == 'g') {
      int kl, sh, ua; fscanf(f, "%d %f %f %f %f %f %f %f %f %f %f %f %f %f %f %d %d %f %f %f %f %f", &kl, &G.original, &G.ambient,
        &G.ambientColor[0], &G.ambientColor[1], &G.ambientColor[2], &G.exposure, &G.contrast, &G.saturation, &G.depth, &G.parallax,
        &G.camYaw, &G.camPitch, &G.normal, &G.rim, &sh, &ua, &G.fog, &G.fogStart, &G.fogColor[0], &G.fogColor[1], &G.fogColor[2]);
      G.keepLook = kl; G.shadows = sh; G.useAlpha = ua;
    } else {
      asena::LightIn l; int s;
      fscanf(f, "%d %f %f %f %f %f %f %f %f %f %f %f %f %f %f %f %f %f %d", &l.type, &l.x, &l.y, &l.z, &l.tx, &l.ty, &l.tz, &l.az, &l.el,
        &l.color[0], &l.color[1], &l.color[2], &l.kelvin, &l.intensity, &l.radius, &l.cone, &l.softness, &l.glow, &s);
      l.shadows = s; ls.push_back(l);
    }
  }
  fclose(f);
  std::vector<asena::LightGPU> L; for (auto& l : ls) L.push_back(asena::prepare(l, (float)w / h));

  std::vector<float> out((size_t)w * h * 4);
  auto t0 = std::chrono::steady_clock::now();
  unsigned nt = std::max(1u, std::thread::hardware_concurrency()); std::vector<std::thread> th;
  for (unsigned t = 0; t < nt; t++) th.emplace_back([&, t] { asena::render(P, G, L.data(), (int)L.size(), out.data(), h * t / nt, h * (t + 1) / nt); });
  for (auto& t : th) t.join();
  printf("render %.1f ms on %u threads  ", std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count(), nt);

  std::vector<unsigned char> px(out.size()); for (size_t i = 0; i < out.size(); i++) px[i] = (unsigned char)std::lround(asena::clampf(out[i], 0, 1) * 255);
  FILE* r = fopen(argv[3], "rb"); std::vector<unsigned char> ref(px.size()); fread(ref.data(), 1, ref.size(), r); fclose(r);
  // compare where the app's pixel is visible; report mean / p99 / max channel error in 8-bit steps
  std::vector<int> hist(256, 0); double sum = 0; long n = 0; int mx = 0;
  for (size_t i = 0; i < px.size(); i += 4) {
    if (ref[i + 3] < 8 && px[i + 3] < 8) continue;
    for (int c = 0; c < 4; c++) { int e = std::abs(px[i + c] - ref[i + c]); hist[e]++; sum += e; n++; mx = std::max(mx, e); }
  }
  long acc = 0; int p99 = 0; for (int e = 0; e < 256; e++) { acc += hist[e]; if (acc >= n * 0.99) { p99 = e; break; } }
  // side by side: app | native | 8x difference
  std::vector<unsigned char> sb((size_t)w * 3 * h * 3);
  for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) for (int c = 0; c < 3; c++) {
    size_t i = ((size_t)y * w + x) * 4 + c, o = ((size_t)y * w * 3 + x) * 3 + c;
    sb[o] = ref[i]; sb[o + (size_t)w * 3] = px[i]; sb[o + (size_t)w * 6] = (unsigned char)std::min(255, std::abs(px[i] - ref[i]) * 8);
  }
  stbi_write_png(argv[4], w * 3, h, 3, sb.data(), w * 9);
  printf("mean %.3f  p99 %d  max %d  (8-bit steps)\n", n ? sum / n : 0, p99, mx);
  return p99 <= 2 ? 0 : 1;
}
