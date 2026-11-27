# Asena Relight

Footage in, 8 VFX passes out (source, alpha, depth, normal, base color, roughness, specular, metallic), then relight it in the Asena Relight app, Blender, or After Effects. Everything runs locally; nothing is uploaded.

Models (both open licence, both run on CPU or any GPU via DirectML):
- Depth: Depth Anything V2 Small, 47 MB (Apache-2.0)
- Auto background: U²-Net-p, 4 MB (Apache-2.0)

Every other pass, and the Roto-style brush, is plain code.

Free and open source (GPL-3.0). Made by [Asenavfx](https://www.instagram.com/asenavfx/) · [asenatools.com](https://asenatools.com)

## Download

Get the installers (desktop app, After Effects panel, Blender add-on) from the [Releases](../../releases) page. Each file has a SHA-256 checksum next to it.

## Build from source

1. Install Node.js 20+.
2. Download the two model files from the latest release (`depth_anything_v2_small_fp16.onnx`, `u2netp.onnx`) into `engine/models/`. They are not stored in the repo because of their size.
3. `cd engine && npm install`, then `cd ../app && npm install && npm start`.

The native After Effects plugin (`native/ae/`) needs the [Adobe After Effects SDK](https://developer.adobe.com/after-effects/), which Adobe does not allow to be redistributed. Put it in `sdk/` before running `native/ae/build.ps1`. Everything else builds without it.

## Parts

| folder | what |
| --- | --- |
| `engine/` | CLI: `node engine/passgen.js generate clip.mp4 -o clip_passes [--alpha keep\|auto\|roto\|ignore]` |
| `web/` | the Asena Relight interface (WebGL), shared by the app and the After Effects panel |
| `app/` | desktop app: `cd app && npm install && npm start` |
| `blender/asena_relight/` | Blender 4.2+ add-on (installable zip in `dist/`) |
| `CSXS/` + `ae/` | After Effects 2021+ panel |

## Working in the app

- **Camera / 3D** (Tab): Camera shows the final shot. 3D shows the footage as a depth mesh so lights can be placed and aimed in space (drag empty space to orbit, Shift-drag to pan, scroll to zoom).
- **Lights** (1–4): point, spot, area, sun. Drag a light, or its diamond target handle. Position Z below 0 puts it behind the subject for rim light.
- **Animate**: click a property's diamond or stopwatch, move the playhead, change the value; keys are set automatically. F9 Easy Ease, Shift+F3 graph editor, J/K jump between keys.
- **?** shows every shortcut. Ctrl+Z / Ctrl+Shift+Z undo / redo. Ctrl+S saves an `.asena` project.

## After Effects: Live Link

The panel is a controller; After Effects does the viewing and keyframing.
1. Select the footage layer > **Generate From Selected Layer**.
2. Add lights from the panel (or the Layer menu). Move them with the Composition panel gizmos and keyframe them in the AE timeline.
3. Turn on **Live preview in comp**: an "Asena Live" layer updates as lights move or the time indicator changes.
4. **Render to Comp** renders every frame with the keyed AE lights and replaces the live layer with the video.

## Background (cut-out)

In the app's Background panel:

- **Footage**: uses the clip's own transparency (ProRes 4444, PNG, a Roto Brushed layer in After Effects).
- **Auto**: one click; a 4 MB model finds the main subject. Best on one clear person or character.
- **Brush**: paint green over what to keep and red over what to remove (B / E, Alt flips). The cut follows the subject through the clip. Add strokes on any frame where it drifts.
  - Method: geodesic segmentation on colour + edges, propagated frame to frame. It's the same family of technique as the original Roto Brush (Video SnapCut), built from the published research, not Adobe's code.
- **Off**: full frame.

## Blender

Edit > Preferences > Add-ons > Install from disk > `dist/asena_relight_blender.zip`. N-panel > **Asena**:
- **Import Passes** (zip or folder) builds a plane, a fitted camera and the material.
- **Keep Original Look** (default) leaves your footage untouched until you add lights. Off = full PBR relight.

## After Effects

1. `powershell -ExecutionPolicy Bypass -File ae\install-dev.ps1` (unsigned dev install, needs Node on PATH)
2. Restart AE > Window > Extensions > **Asena Relight**
3. Save the project, select a layer, **Generate from layer**, light it, **Add to comp**.
   - A relit layer lands above yours (same size, fps, timing).
   - A switched-off **Passes** precomp holds every pass.

## CapCut / Premiere / Resolve / anything

App > Open video > light it > Export video (.mp4, or .mov to keep alpha) > import into your editor.

## Self-checks

`node engine/test/probe.test.js` · `node engine/test/roto.test.js` · `blender -b --factory-startup --python blender/test_addon.py -- <passes> <outdir>`

## Licence

Asena Relight is free software under the [GNU GPL v3.0 or later](LICENSE).

**Additional permission (GPL section 7):** as a special exception, you may link the After Effects plugin in `native/ae/` with the Adobe After Effects SDK and distribute the result, without the SDK itself being covered by the GPL.

Third-party parts keep their own licences:
- Depth Anything V2 Small: Apache-2.0
- U²-Net-p: Apache-2.0
- stb_image: MIT / public domain
- Inter and JetBrains Mono fonts: SIL OFL
- Electron, onnxruntime: MIT
- The installers bundle an FFmpeg build (via ffmpeg-static), which is GPL.

After Effects is a trademark of Adobe. This project is not affiliated with or endorsed by Adobe.
