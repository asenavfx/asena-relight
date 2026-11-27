// ASENA Relight: native After Effects effect. Relights the layer it is applied to with up to four lights,
// reading the layer's Asena passes (normal, depth, matte, material) straight from disk: nothing is added to
// the timeline. The panel generates the passes and writes a small link file; the effect's "Pass Set" value
// names that file. The light maths is relight_core.h, checked pixel-for-pixel against the Asena Relight app.
#include "AEConfig.h"
#include "entry.h"
#include "AE_Effect.h"
#include "AE_EffectCB.h"
#include "AE_EffectCBSuites.h"
#include "AE_Macros.h"
#include "AEFX_SuiteHandlerTemplate.h"
#include "Param_Utils.h"
#include "../relight_core.h"
#define STB_IMAGE_IMPLEMENTATION
#define STBI_WINDOWS_UTF8
#define STBI_ONLY_PNG
#include "../third_party/stb_image.h"
#include <vector>
#include <string>
#include <map>
#include <list>
#include <memory>
#include <mutex>
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <regex>
#include <filesystem>

#define MAJOR_VERSION 1
#define MINOR_VERSION 0
#define BUG_VERSION 0
#define STAGE_VERSION PF_Stage_RELEASE
#define BUILD_VERSION 1

// Parameter indices double as disk IDs; never reorder (saved projects and the panel address them).
// Keep in sync with ae/effect.jsx (PG_P / PG_L) and web/viewer.js (FXP / FXL).
enum {
  P_INPUT = 0, P_LINK,
  P_LOOK, P_KEEPLOOK, P_ORIGINAL, P_AMBIENT, P_AMBCOLOR, P_EXPOSURE, P_CONTRAST, P_SATURATION, P_DEPTHSCALE,
  P_NORMALSTR, P_RIM, P_SHADOWS, P_USEMATTE, P_BACKGROUND, P_FOG, P_FOGSTART, P_FOGCOLOR, P_LOOK_END,
  P_LIGHT0
};
enum { L_TOPIC, L_ON, L_TYPE, L_POS, L_Z, L_TARGET, L_AZ, L_EL, L_COLOR, L_KELVIN, L_INTENSITY, L_RADIUS, L_CONE,
       L_SOFT, L_GLOW, L_SHADOWS, L_END, L_COUNT };
static const int NUM_LIGHTS = 4;
static const int NUM_PARAMS = P_LIGHT0 + NUM_LIGHTS * L_COUNT;

static PF_Err About(PF_InData* in_data, PF_OutData* out_data) {
  PF_SPRINTF(out_data->return_msg, "ASENA Relight %d.%d\rRelights footage from Asena passes: normal, depth, matte and material.",
             MAJOR_VERSION, MINOR_VERSION);
  return PF_Err_NONE;
}

static PF_Err GlobalSetup(PF_InData* in_data, PF_OutData* out_data) {
  out_data->my_version = PF_VERSION(MAJOR_VERSION, MINOR_VERSION, BUG_VERSION, STAGE_VERSION, BUILD_VERSION);
  out_data->out_flags = PF_OutFlag_DEEP_COLOR_AWARE;
  out_data->out_flags2 = PF_OutFlag2_PARAM_GROUP_START_COLLAPSED_FLAG | PF_OutFlag2_SUPPORTS_SMART_RENDER |
                         PF_OutFlag2_FLOAT_COLOR_AWARE | PF_OutFlag2_SUPPORTS_THREADED_RENDERING;
  return PF_Err_NONE;
}

static PF_Err ParamsSetup(PF_InData* in_data, PF_OutData* out_data) {
  PF_ParamDef def;
  const A_long collapsed = PF_ParamFlag_START_COLLAPSED;

  PF_ADD_FLOAT_SLIDERX("Pass Set", 0, 9999999, 0, 9999999, 0, 0, PF_ValueDisplayFlag_NONE, 0, P_LINK);

  AEFX_CLR_STRUCT(def); PF_ADD_TOPICX("Look", 0, P_LOOK);
  PF_ADD_CHECKBOXX("Use Footage Colors", TRUE, 0, P_KEEPLOOK);
  PF_ADD_FLOAT_SLIDERX("Original", 0, 4, 0, 2, 1, 2, PF_ValueDisplayFlag_NONE, 0, P_ORIGINAL);
  PF_ADD_FLOAT_SLIDERX("Ambient", 0, 4, 0, 1, 0, 2, PF_ValueDisplayFlag_NONE, 0, P_AMBIENT);
  AEFX_CLR_STRUCT(def); PF_ADD_COLOR("Ambient Color", 255, 255, 255, P_AMBCOLOR);
  PF_ADD_FLOAT_SLIDERX("Exposure", -10, 10, -4, 4, 0, 2, PF_ValueDisplayFlag_NONE, 0, P_EXPOSURE);
  PF_ADD_FLOAT_SLIDERX("Contrast", 0, 4, 0, 2, 1, 2, PF_ValueDisplayFlag_NONE, 0, P_CONTRAST);
  PF_ADD_FLOAT_SLIDERX("Saturation", 0, 4, 0, 2, 1, 2, PF_ValueDisplayFlag_NONE, 0, P_SATURATION);
  PF_ADD_FLOAT_SLIDERX("Depth Scale", 0, 4, 0, 1, 0.25, 2, PF_ValueDisplayFlag_NONE, 0, P_DEPTHSCALE);
  PF_ADD_FLOAT_SLIDERX("Normal Strength", 0, 4, 0, 2, 1, 2, PF_ValueDisplayFlag_NONE, 0, P_NORMALSTR);
  PF_ADD_FLOAT_SLIDERX("Rim Wrap", 0, 4, 0, 2, 1, 2, PF_ValueDisplayFlag_NONE, 0, P_RIM);
  PF_ADD_CHECKBOXX("Contact Shadows", TRUE, 0, P_SHADOWS);
  PF_ADD_CHECKBOXX("Use Matte", TRUE, 0, P_USEMATTE);
  AEFX_CLR_STRUCT(def); PF_ADD_POPUP("Background", 2, 1, "Original Footage|Transparent", P_BACKGROUND);
  PF_ADD_FLOAT_SLIDERX("Depth Fog", 0, 1, 0, 1, 0, 2, PF_ValueDisplayFlag_NONE, 0, P_FOG);
  PF_ADD_FLOAT_SLIDERX("Fog Start", 0, 1, 0, 1, 0.3, 2, PF_ValueDisplayFlag_NONE, 0, P_FOGSTART);
  AEFX_CLR_STRUCT(def); PF_ADD_COLOR("Fog Color", 27, 36, 51, P_FOGCOLOR);
  AEFX_CLR_STRUCT(def); PF_END_TOPIC(P_LOOK_END);

  // Light 1 starts on as a warm key, upper left; the others start off, spread around the frame.
  const float px[] = { 22, 78, 50, 50 }, py[] = { 22, 30, 8, 80 };
  for (int i = 0; i < NUM_LIGHTS; i++) {
    const int b = P_LIGHT0 + i * L_COUNT;
    char name[32]; PF_SPRINTF(name, "Light %d", i + 1);
    AEFX_CLR_STRUCT(def); PF_ADD_TOPICX(name, i ? collapsed : 0, b + L_TOPIC);
    PF_ADD_CHECKBOXX("Enabled", i == 0, 0, b + L_ON);
    PF_ADD_POPUPX("Type", 4, 1, "Point|Sun|Spot|Area", 0, b + L_TYPE);
    AEFX_CLR_STRUCT(def); PF_ADD_POINT("Position", px[i], py[i], FALSE, b + L_POS);
    PF_ADD_FLOAT_SLIDERX("Distance", -5, 5, -1.5, 1.5, 0.6, 2, PF_ValueDisplayFlag_NONE, 0, b + L_Z);
    AEFX_CLR_STRUCT(def); PF_ADD_POINT("Aim At", 50, 50, FALSE, b + L_TARGET);
    AEFX_CLR_STRUCT(def); PF_ADD_ANGLE("Sun Direction", -35, b + L_AZ);
    PF_ADD_FLOAT_SLIDERX("Sun Elevation", -90, 90, -90, 90, 30, 1, PF_ValueDisplayFlag_NONE, 0, b + L_EL);
    AEFX_CLR_STRUCT(def); PF_ADD_COLOR("Color", 255, 255, 255, b + L_COLOR);
    PF_ADD_FLOAT_SLIDERX("Temperature (K)", 1000, 20000, 1500, 12000, 5200, 0, PF_ValueDisplayFlag_NONE, 0, b + L_KELVIN);
    PF_ADD_FLOAT_SLIDERX("Intensity", 0, 100, 0, 10, 2, 2, PF_ValueDisplayFlag_NONE, 0, b + L_INTENSITY);
    PF_ADD_FLOAT_SLIDERX("Falloff", 0.01, 10, 0.05, 3, 0.8, 2, PF_ValueDisplayFlag_NONE, 0, b + L_RADIUS);
    PF_ADD_FLOAT_SLIDERX("Cone Angle", 1, 170, 1, 120, 28, 1, PF_ValueDisplayFlag_NONE, 0, b + L_CONE);
    PF_ADD_FLOAT_SLIDERX("Cone Softness", 0, 1, 0, 1, 0.35, 2, PF_ValueDisplayFlag_NONE, 0, b + L_SOFT);
    PF_ADD_FLOAT_SLIDERX("Glow", 0, 4, 0, 2, 0, 2, PF_ValueDisplayFlag_NONE, 0, b + L_GLOW);
    PF_ADD_CHECKBOXX("Casts Shadows", TRUE, 0, b + L_SHADOWS);
    AEFX_CLR_STRUCT(def); PF_END_TOPIC(b + L_END);
  }
  out_data->num_params = NUM_PARAMS;
  return PF_Err_NONE;
}

// ------------------------------------------------------------------------------------------------ passes on disk
// Link file %APPDATA%\ASENA\links\<Pass Set>.txt, written by the panel, "key=value" per line (UTF-8):
//   dir, fps, frames, offset (layer time in seconds of pass frame 1), and per pass a printf pattern
//   (normal, depth, alpha, basecolor, roughness, specular, metallic), relative to dir.
struct Link { std::string dir; double fps = 24, offset = 0; int frames = 0; std::map<std::string, std::string> pass; };

static bool readLink(long id, Link& L) {
  wchar_t* app = _wgetenv(L"APPDATA"); if (!app || id <= 0) return false;
  std::wstring path = std::wstring(app) + L"\\ASENA\\links\\" + std::to_wstring(id) + L".txt";
  FILE* f = _wfopen(path.c_str(), L"rb"); if (!f) return false;
  char line[4096];
  while (fgets(line, sizeof line, f)) {
    std::string s(line); while (!s.empty() && (s.back() == '\n' || s.back() == '\r')) s.pop_back();
    size_t eq = s.find('='); if (eq == std::string::npos) continue;
    std::string k = s.substr(0, eq), v = s.substr(eq + 1);
    if (k == "dir") L.dir = v; else if (k == "fps") L.fps = atof(v.c_str()); else if (k == "frames") L.frames = atoi(v.c_str());
    else if (k == "offset") L.offset = atof(v.c_str()); else if (std::regex_match(v, std::regex("[^%]*%0[1-9]d[^%]*"))) L.pass[k] = v; // exactly one %0Nd: used as a format string
  }
  fclose(f);
  return !L.dir.empty() && L.frames > 0 && L.fps > 0;
}

struct Img { int w = 0, h = 0, ch = 0; std::vector<float> px; };
// Pass images decoded AND resampled to the render size, most recent first. Dragging a light re-renders the same
// frame at the same size, so it never decodes or resamples again: the lighting is the only work.
static std::mutex g_cacheLock;
static std::list<std::pair<std::string, std::shared_ptr<Img>>> g_cache;
static const size_t CACHE_MAX = 24; // about three frames of seven passes

static void resample(const Img& s, int w, int h, std::vector<float>& out) {
  const int ch = s.ch; out.resize((size_t)w * h * ch);
  for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
    float fx = asena::clampf((x + 0.5f) * s.w / w - 0.5f, 0, (float)(s.w - 1)), fy = asena::clampf((y + 0.5f) * s.h / h - 0.5f, 0, (float)(s.h - 1));
    int x0 = (int)fx, y0 = (int)fy, x1 = (std::min)(x0 + 1, s.w - 1), y1 = (std::min)(y0 + 1, s.h - 1); float tx = fx - x0, ty = fy - y0;
    for (int c = 0; c < ch; c++) {
      float a = s.px[((size_t)y0 * s.w + x0) * ch + c], b = s.px[((size_t)y0 * s.w + x1) * ch + c];
      float cc = s.px[((size_t)y1 * s.w + x0) * ch + c], d = s.px[((size_t)y1 * s.w + x1) * ch + c];
      out[((size_t)y * w + x) * ch + c] = (a + (b - a) * tx) * (1 - ty) + (cc + (d - cc) * tx) * ty;
    }
  }
}

static std::shared_ptr<Img> loadPass(const std::string& file, int ch, int w, int h) {
  // the file date is part of the key: a rebuilt matte or regenerated pass (same file name) is read again
  std::error_code ec;
  const auto stamp = std::filesystem::last_write_time(std::filesystem::u8path(file), ec).time_since_epoch().count();
  const std::string key = file + "#" + std::to_string(ch) + "#" + std::to_string(w) + "x" + std::to_string(h) + "#" + std::to_string(stamp);
  {
    std::lock_guard<std::mutex> g(g_cacheLock);
    for (auto it = g_cache.begin(); it != g_cache.end(); ++it)
      if (it->first == key) { auto img = it->second; g_cache.splice(g_cache.begin(), g_cache, it); return img; }
  }
  int iw, ih, n; unsigned char* p = stbi_load(file.c_str(), &iw, &ih, &n, ch);
  if (!p) return nullptr;
  Img raw; raw.w = iw; raw.h = ih; raw.ch = ch; raw.px.resize((size_t)iw * ih * ch);
  for (size_t i = 0; i < raw.px.size(); i++) raw.px[i] = p[i] / 255.f;
  stbi_image_free(p);
  auto img = std::make_shared<Img>(); img->w = w; img->h = h; img->ch = ch;
  if (iw == w && ih == h) img->px.swap(raw.px); else resample(raw, w, h, img->px);
  std::lock_guard<std::mutex> g(g_cacheLock);
  g_cache.emplace_front(key, img);
  while (g_cache.size() > CACHE_MAX) g_cache.pop_back();
  return img;
}

static std::string framePath(const Link& L, const std::string& pattern, int frame) {
  char name[1024]; snprintf(name, sizeof name, pattern.c_str(), frame);
  return L.dir + "/" + name;
}

// ------------------------------------------------------------------------------------------------ render
static PF_Err PreRender(PF_InData* in_data, PF_OutData* out_data, PF_PreRenderExtra* extra) {
  PF_Err err = PF_Err_NONE;
  // Lighting reads neighbouring pixels (shadows), so always work on the whole layer.
  PF_RenderRequest req = extra->input->output_request;
  req.rect.left = req.rect.top = -30000; req.rect.right = req.rect.bottom = 30000;
  req.preserve_rgb_of_zero_alpha = TRUE;
  PF_CheckoutResult in_result;
  ERR(extra->cb->checkout_layer(in_data->effect_ref, P_INPUT, P_INPUT, &req, in_data->current_time, in_data->time_step,
                                in_data->time_scale, &in_result));
  extra->output->result_rect = in_result.result_rect;
  extra->output->max_result_rect = in_result.max_result_rect;
  extra->output->flags |= PF_RenderOutputFlag_RETURNS_EXTRA_PIXELS;
  return err;
}

// Input world (any depth) -> straight rgb + alpha planes.
static void readWorld(PF_EffectWorld* wd, PF_PixelFormat fmt, std::vector<float>& rgb3, std::vector<float>& a) {
  const int w = wd->width, h = wd->height; rgb3.resize((size_t)w * h * 3); a.resize((size_t)w * h);
  for (int y = 0; y < h; y++) {
    char* row = (char*)wd->data + (size_t)y * wd->rowbytes;
    for (int x = 0; x < w; x++) {
      const size_t i = (size_t)y * w + x; float* c = &rgb3[i * 3];
      if (fmt == PF_PixelFormat_ARGB128) { PF_PixelFloat* p = (PF_PixelFloat*)row + x; c[0] = p->red; c[1] = p->green; c[2] = p->blue; a[i] = p->alpha; }
      else if (fmt == PF_PixelFormat_ARGB64) { PF_Pixel16* p = (PF_Pixel16*)row + x; const float k = 1.f / PF_MAX_CHAN16; c[0] = p->red * k; c[1] = p->green * k; c[2] = p->blue * k; a[i] = p->alpha * k; }
      else { PF_Pixel8* p = (PF_Pixel8*)row + x; const float k = 1.f / 255; c[0] = p->red * k; c[1] = p->green * k; c[2] = p->blue * k; a[i] = p->alpha * k; }
    }
  }
}
// Relit RGBA (or null: pass through) -> output world; optionally over the original footage.
static void writeWorld(PF_EffectWorld* wd, PF_PixelFormat fmt, const float* lit, const std::vector<float>& src3, const std::vector<float>& srcA, bool overOriginal) {
  const int w = wd->width, h = wd->height;
  for (int y = 0; y < h; y++) {
    char* row = (char*)wd->data + (size_t)y * wd->rowbytes;
    for (int x = 0; x < w; x++) {
      const size_t i = (size_t)y * w + x;
      float c[4] = { src3[i * 3], src3[i * 3 + 1], src3[i * 3 + 2], srcA[i] };
      if (lit) {
        const float* l = lit + i * 4;
        if (overOriginal) {
          const float A = l[3] + srcA[i] * (1 - l[3]);
          for (int k = 0; k < 3; k++) c[k] = A > 0 ? (l[k] * l[3] + src3[i * 3 + k] * srcA[i] * (1 - l[3])) / A : 0;
          c[3] = A;
        } else for (int k = 0; k < 4; k++) c[k] = l[k];
      }
      if (fmt == PF_PixelFormat_ARGB128) { PF_PixelFloat* o = (PF_PixelFloat*)row + x; o->red = c[0]; o->green = c[1]; o->blue = c[2]; o->alpha = c[3]; }
      else if (fmt == PF_PixelFormat_ARGB64) {
        PF_Pixel16* o = (PF_Pixel16*)row + x; auto q = [](float v) { return (A_u_short)(asena::clampf(v, 0, 1) * PF_MAX_CHAN16 + 0.5f); };
        o->red = q(c[0]); o->green = q(c[1]); o->blue = q(c[2]); o->alpha = q(c[3]);
      } else {
        PF_Pixel8* o = (PF_Pixel8*)row + x; auto q = [](float v) { return (A_u_char)(asena::clampf(v, 0, 1) * 255 + 0.5f); };
        o->red = q(c[0]); o->green = q(c[1]); o->blue = q(c[2]); o->alpha = q(c[3]);
      }
    }
  }
}

struct Job { const asena::Passes* P; const asena::Global* G; const asena::LightGPU* L; int n; float* out; int h; int bands; };
static PF_Err renderBand(void* refcon, A_long, A_long i, A_long) {
  Job* j = (Job*)refcon;
  asena::render(*j->P, *j->G, j->L, j->n, j->out, j->h * i / j->bands, j->h * (i + 1) / j->bands);
  return PF_Err_NONE;
}

static float fl(PF_ParamDef& d) { return (float)d.u.fs_d.value; }
static void rgb(PF_ParamDef& d, float* c) { c[0] = d.u.cd.value.red / 255.f; c[1] = d.u.cd.value.green / 255.f; c[2] = d.u.cd.value.blue / 255.f; }

static PF_Err SmartRender(PF_InData* in_data, PF_OutData* out_data, PF_SmartRenderExtra* extra) {
  PF_Err err = PF_Err_NONE, err2 = PF_Err_NONE;
  PF_EffectWorld *input = NULL, *output = NULL;
  ERR(extra->cb->checkout_layer_pixels(in_data->effect_ref, P_INPUT, &input));
  ERR(extra->cb->checkout_output(in_data->effect_ref, &output));
  if (err || !input || !output) return err;

  std::vector<PF_ParamDef> p(NUM_PARAMS);
  for (int i = 1; i < NUM_PARAMS && !err; i++) {
    AEFX_CLR_STRUCT(p[i]);
    ERR(PF_CHECKOUT_PARAM(in_data, i, in_data->current_time, in_data->time_step, in_data->time_scale, &p[i]));
  }

  AEFX_SuiteScoper<PF_WorldSuite2> ws(in_data, kPFWorldSuite, kPFWorldSuiteVersion2, out_data);
  AEFX_SuiteScoper<PF_Iterate8Suite1> it(in_data, kPFIterate8Suite, kPFIterate8SuiteVersion1, out_data);
  PF_PixelFormat fmt = PF_PixelFormat_INVALID, inFmt = PF_PixelFormat_INVALID;
  if (!err) err = ws->PF_GetPixelFormat(output, &fmt);
  if (!err) err = ws->PF_GetPixelFormat(input, &inFmt);

  if (!err) {
    const int w = output->width, h = output->height;
    const size_t n = (size_t)w * h;
    std::vector<float> src3, srcA; readWorld(input, inFmt, src3, srcA);
    if (input->width != w || input->height != h) { // never expected (result rect = input rect), but stay safe
      Img s3, sa; s3.w = sa.w = input->width; s3.h = sa.h = input->height; s3.ch = 3; sa.ch = 1; s3.px.swap(src3); sa.px.swap(srcA);
      resample(s3, w, h, src3); resample(sa, w, h, srcA);
    }

    // passes for the frame this layer time shows, at this render's size
    Link link; std::shared_ptr<Img> img[7];
    const char* keys[7] = { "normal", "depth", "alpha", "basecolor", "roughness", "specular", "metallic" };
    const int chans[7] = { 3, 1, 1, 3, 1, 1, 1 };
    if (readLink((long)std::lround(fl(p[P_LINK])), link)) {
      const double t = (double)in_data->current_time / in_data->time_scale;
      int frame = (int)std::floor((t - link.offset) * link.fps + 1e-3) + 1;
      frame = (std::max)(1, (std::min)(link.frames, frame));
      for (int k = 0; k < 7; k++) if (link.pass.count(keys[k])) img[k] = loadPass(framePath(link, link.pass[keys[k]], frame), chans[k], w, h);
    }

    std::vector<float> out;
    if (img[0] || img[1]) {
      auto plane = [&](int k) { return img[k] ? img[k]->px.data() : (const float*)nullptr; };
      std::vector<float> flatN, midD, matte;
      if (!img[0]) { flatN.assign(n * 3, 0.5f); for (size_t i = 2; i < flatN.size(); i += 3) flatN[i] = 1.f; }
      if (!img[1]) midD.assign(n, 0.5f);
      // matte = the alpha pass, limited by the layer's own alpha when it has any (masks drawn after the passes still cut)
      const float* mat = plane(2);
      bool layerAlpha = false; for (size_t i = 0; i < n && !layerAlpha; i++) layerAlpha = srcA[i] < 1;
      if (mat && layerAlpha) { matte.resize(n); for (size_t i = 0; i < n; i++) matte[i] = mat[i] * srcA[i]; mat = matte.data(); }

      asena::Passes P; P.w = w; P.h = h;
      P.src = src3.data();
      P.base = plane(3) ? plane(3) : src3.data();
      P.nrm = plane(0) ? plane(0) : flatN.data();
      P.dep = plane(1) ? plane(1) : midD.data();
      P.alpha = mat ? mat : srcA.data();
      P.rough = plane(4); P.spec = plane(5); P.metal = plane(6);

      asena::Global G;
      G.keepLook = p[P_KEEPLOOK].u.bd.value != 0; G.original = fl(p[P_ORIGINAL]); G.ambient = fl(p[P_AMBIENT]); rgb(p[P_AMBCOLOR], G.ambientColor);
      G.exposure = fl(p[P_EXPOSURE]); G.contrast = fl(p[P_CONTRAST]); G.saturation = fl(p[P_SATURATION]); G.depth = fl(p[P_DEPTHSCALE]);
      G.parallax = 0; G.normal = fl(p[P_NORMALSTR]); G.rim = fl(p[P_RIM]); G.shadows = p[P_SHADOWS].u.bd.value != 0;
      G.useAlpha = p[P_USEMATTE].u.bd.value != 0; G.fog = fl(p[P_FOG]); G.fogStart = fl(p[P_FOGSTART]); rgb(p[P_FOGCOLOR], G.fogColor);

      // Point values arrive in the pixels of the buffer being rendered (already scaled for Half / Quarter preview,
      // see the SDK's CCU sample), so normalise against that same buffer: lights stay put at any resolution.
      const float lw = (float)w, lh = (float)h;
      std::vector<asena::LightGPU> L;
      for (int i = 0; i < NUM_LIGHTS; i++) {
        PF_ParamDef* q = &p[P_LIGHT0 + i * L_COUNT];
        if (!q[L_ON].u.bd.value) continue;
        asena::LightIn l;
        l.type = q[L_TYPE].u.pd.value - 1;
        l.x = (float)FIX_2_FLOAT(q[L_POS].u.td.x_value) / lw; l.y = 1 - (float)FIX_2_FLOAT(q[L_POS].u.td.y_value) / lh; l.z = fl(q[L_Z]);
        l.tx = (float)FIX_2_FLOAT(q[L_TARGET].u.td.x_value) / lw; l.ty = 1 - (float)FIX_2_FLOAT(q[L_TARGET].u.td.y_value) / lh; l.tz = 0;
        l.az = (float)FIX_2_FLOAT(q[L_AZ].u.ad.value); l.el = fl(q[L_EL]);
        rgb(q[L_COLOR], l.color); l.kelvin = fl(q[L_KELVIN]); l.intensity = fl(q[L_INTENSITY]); l.radius = fl(q[L_RADIUS]);
        l.cone = fl(q[L_CONE]); l.softness = fl(q[L_SOFT]); l.glow = fl(q[L_GLOW]); l.shadows = q[L_SHADOWS].u.bd.value != 0;
        L.push_back(asena::prepare(l, (float)w / h));
      }

      out.resize(n * 4);
      Job job = { &P, &G, L.data(), (int)L.size(), out.data(), h, (std::min)(h, 128) };
      err = it->iterate_generic(job.bands, &job, renderBand);
    }
    // no passes found: the layer passes through untouched
    if (!err) writeWorld(output, fmt, out.empty() ? nullptr : out.data(), src3, srcA, p[P_BACKGROUND].u.pd.value == 1);
  }
  for (int i = 1; i < NUM_PARAMS; i++) if (p[i].param_type) ERR2(PF_CHECKIN_PARAM(in_data, &p[i]));
  return err;
}

extern "C" DllExport PF_Err PluginDataEntryFunction2(PF_PluginDataPtr inPtr, PF_PluginDataCB2 inPluginDataCallBackPtr,
                                                    SPBasicSuite* inSPBasicSuitePtr, const char* inHostName, const char* inHostVersion) {
  PF_Err result = PF_Err_INVALID_CALLBACK;
  result = PF_REGISTER_EFFECT_EXT2(inPtr, inPluginDataCallBackPtr, "ASENA Relight", "ASENA Relight", "ASENA", AE_RESERVED_INFO,
                                   "EffectMain", "https://asena.studio");
  return result;
}

extern "C" DllExport PF_Err EffectMain(PF_Cmd cmd, PF_InData* in_data, PF_OutData* out_data, PF_ParamDef* params[], PF_LayerDef* output, void* extra) {
  PF_Err err = PF_Err_NONE;
  try {
    switch (cmd) {
      case PF_Cmd_ABOUT: err = About(in_data, out_data); break;
      case PF_Cmd_GLOBAL_SETUP: err = GlobalSetup(in_data, out_data); break;
      case PF_Cmd_PARAMS_SETUP: err = ParamsSetup(in_data, out_data); break;
      case PF_Cmd_SMART_PRE_RENDER: err = PreRender(in_data, out_data, (PF_PreRenderExtra*)extra); break;
      case PF_Cmd_SMART_RENDER: err = SmartRender(in_data, out_data, (PF_SmartRenderExtra*)extra); break;
      default: break;
    }
  } catch (PF_Err& e) { err = e; } catch (...) { err = PF_Err_OUT_OF_MEMORY; }
  return err;
}
