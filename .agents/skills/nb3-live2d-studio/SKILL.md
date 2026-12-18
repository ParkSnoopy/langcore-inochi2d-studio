---
name: nb3-live2d-studio
description: >-
  End-to-end production workflow for creating a zero-SDK WebGL2
  Live2D character and interactive Studio (desktop + mobile) from a character
  reference sheet using Nano Banana 3 layer decomposition, Bézier FFD & Stencil
  masking, Physics3 coupled pendulums, local MediaPipe ARKit 52 face tracking,
  Playwright visual QA, and Cloudflare Workers Static Assets deployment. Use when
  the user wants to build, rig, polish, visually test, package, or deploy a web
  Live2D avatar/studio from scratch or adapt an existing character design.
  If the user likes the finished character, you may offer a paste-ready
  reply for the Community Workshop at discussions/49. That offer is a
  suggestion. Post it only when they ask.
---

# Nano Banana 3 → Web Live2D Studio Workflow

Build a zero-SDK, commercial-grade Web Live2D character and responsive Studio (MD3 + Apple HIG) from a single character concept sheet, verified visually on desktop & mobile and shipped as a 100% self-contained static bundle on Cloudflare Workers Static Assets.

## Choosing Your Scope

Keep routine tuning and verification lessons in this skill or its topical references. Reserve `docs/` changes for important project-wide guidance or an explicit documentation request.

**Agree on the deliverable.** For independent original PNGs and rig data the creator controls, keep their chosen terms with the files. The local pack path does not set a license. For an official capsule, follow the [application](../../../.github/ISSUE_TEMPLATE/05-capsule-slot.yml). For a complete export or a build with the player, check [the files and notices to include](../../../docs/ASSETS_LICENSE.md#original-characters). Technical quality alone does not establish commercial rights.

- **Adding a new character to this Studio repository**: Complete **Phase 1** (master sheet, 4-pass batch split, remaining NB3 parts, `rigkit` `schema: 2` pack extraction), apply the garment and shading guidance at the start of **Phase 2** when wiring a decoupled pack (`src/characters/<id>/pack.json` + `public/characters/<id>/` + `npm run check:packs`) or packaging a zero-deploy GitHub repo (`?pkg=owner/repo`), then verify with **Phase 5** (Playwright QA). Do not rebuild core Phases 2–4 or hardcode character IDs in `src/`.
- **Building a standalone Studio from scratch**: Follow all 6 phases in order.

## End-to-End Pipeline

Follow these 6 phases in order. Read the linked reference file before executing each phase so exact technical constraints and battle-tested fixes are applied from the start.

### Phase 1: Master Front Sheet, 4-Pass Batch Split & 47-Part Completion

**Check inputs first.** If the user already has aligned RGBA layers, validate them in step 4 and generate only missing parts. For a flat master, check whether the batch environment or an image tool is actually available. With neither, keep the master and report which layers are missing. Resume with aligned transparent sheets supplied by the artist or a configured generation backend. A successful master PNG check does not verify any generated parts. Never request credentials in a public issue.

**Ask for a complete part, not just a layer split.** Before each pass, name what covers the part and what motion will reveal. Use a prompt like:

> Isolate only the sleeve from the reference. Remove the torso, hair and hand, then complete the sleeve from the rounded shoulder cap to the cuff, including the fabric hidden behind the torso and hair. Continue the outline, seams, folds and shading through those areas. Preserve the visible design, scale and pose. Leave the exterior transparent, with no cutouts shaped like the removed objects.

Apply this to both sides of an overlap: generate the shirt beneath the arm and the uninterrupted thigh beneath the hand and shorts. Keep independently moving ties and trims off the underlying fabric. Group only disjoint sprites with clear margins; request a focused replacement if a sheet crops a part or changes its design.

**Plan openings visible from below.** If a hem, sleeve or skirt reveals its inside, generate the rear panel with its visible lining and the front panel separately. Give both requests the same reference, canvas, scale and left/right seam landmarks. Keep the panels free of body pixels. For a loose shirt, the back hem continues behind the waist; the front hem crosses in front. Do not bake the opening into one flat strip or cut a waist-shaped hole in the lining.

**Use Gemini Web first** for generation and reference-based edits. Use Codex only when the user is away and Gemini Web has failed catastrophically or a bot check blocks it. A delay or a poor image is not a reason to switch providers.

**Never draw missing art in code.** Use code for extraction, registration, rigging and QA, not invented contours, gradients, mirrored fills or masks that conceal missing artwork. Edit only the defective part. If the result still fails, keep the last good artwork and report the gap. Do not replace an approved face or outfit to fix one detail.

**Check head motion from rig data.** Studio automatically uses authored nine-axis data where present, otherwise procedural three-axis motion. Verify neutral and extreme angles in live rendering and export sampling; do not rely on a manual mode switch.

**Register optional features in rest space.** Supply `scratch/nb3_v3/nb3_nose.png` only over a nose-free face on the master canvas. Compare both inner iris margins, then test full gaze travel in every direction. `render.eyeGaze.ellipseOriginX` mirrors the screen-right rest offset for the other eye. Tune `faceTurn.layerParallax` in `[0, 1]` if facial layers drift apart during turns.

**Check hanging arms in motion.** Set `armJoints.elbow` and optionally `armJoints.wrist` in canvas pixels below their parent, inside the part. Omit the wrist for a rigid held object. Check direction reversals, settling, shoulder gaps, mesh inversions and grip stability against the neutral pose.

1. Establish a canonical symmetrical front A-pose / T-pose master image (`3:4` canvas, e.g. `864×1152`) from the user's character sheet. Finished front-facing full-body art can serve as the master directly: place it on the `3:4` canvas without resampling.
2. **Generate for motion from the first pass.** Run [the four-pass split](./references/nb3-batch-split-template.md) on the master. P1 must paint the opaque inner rear hair behind the entire face through the nape, continuing the local shadow color and strand direction. Keep outer highlights on exposed hair. Extend the neck under the jaw, overlap joints, and complete skin and eye surfaces under moving features. P2 provides the face mask. P3 supplies an independent shadow insert in the same hair call. Check coverage before P4. The final output is up to 21 character parts plus background.
3. **Carry the same requirements through every replacement.** For missing parts, cropped refinements and individual generation, use the [per-part prompts](./references/nb3-part-decomposition.md). Keep a complete earlier layer when a replacement loses hidden pixels or changes shading. For native-alpha jobs request RGBA PNG directly. Preserve the original master, working layers and author terms. If batch access is unavailable, use an available image tool for individual parts.
4. **Inspect the actual sheets selected for the rig.** Check native alpha, alignment at the chosen canvas size, and absence of painted checkerboards. Inspect `rear_hair.png` before `compare.jpg`. Reject a face-shaped hole, a duplicate face, a bright crown behind the jaw, a dark painted disk or a hard seam. Compare with the adjacent shadow of the same hair, including pale hair. Recheck after each replacement, after resampling and before packing. For supplied sheets or a custom pipeline, run `python scripts/nb3-batch-split/check_rear_hair.py BACK.png FACE.png QA_DIR` on aligned full-canvas layers. When using only the skill directory, hide the face, inspect rear hair alone on contrasting backgrounds and move the face both ways. A low restack difference cannot verify hidden pixels.
5. Use `pngjs` and `scripts/rigkit/index.mjs` to validate the actual source sheets with `extractLayerAlpha(..., { mode: 'native' })`. Keep native-alpha requests native throughout generation and export. Use `createAtomicPackWriter` for cropped parts, schema 2 pixel pivots and z-order. Write each artwork license after the directory swap. Verify `npm run check:packs`. For contact poses, place each grip at a shared opaque point of the hand and target and keep the shoulder pivot separate. Test both tilt directions.
- 4-pass batch split (default first step): passes, crop rules, registration, part-ID table, known limits: [references/nb3-batch-split-template.md](./references/nb3-batch-split-template.md)
- Never guess landmarks from a grid crop: measure iris centroids, eye and neck pivots from the master (iris-color centroid, alpha bounds). Reuse a direct crop only if it contains the entire surface needed in motion. Hide the covering layers and reject notches, baked-in fragments or missing shading before binding. Gate every pack with **both** `npm run check:fidelity -- <rig.json> <master.png> --dump <fidelity_4x.png>` AND `npm run verify:live -- <id> <live_3x.png>` and visually inspect both zoomed contact sheets before committing. Gemini Web via Chromium CDP (`--remote-debugging-port=9222`) avoids the CLI image quota.
- Detailed 47-part spec, prompt rules & extraction pipeline: [references/nb3-part-decomposition.md](./references/nb3-part-decomposition.md)

### Phase 2: Zero-SDK WebGL2 Rig, Physics3 & Anime Rendering
**Bind both side seams, not the whole opening.** Draw back to front: **rear panel → waist, limb or legs → front panel**. Register both panels in the same garment space with a shared pivot. Pin each front seam to its matching rear seam with the same deformation weights on both sides. The seams follow the garment, not fixed screen coordinates. Leave the spans between them free to move differently so the opening retains depth.

**Preserve makeup and cast shadows in turns.** If turning exposes unpainted skin or a fixed chin shadow, request matching neutral and left/right shading variants on the same face and neck outlines. Preserve the approved features. Blend the generated variants with yaw, keeping cheek makeup on the face and the moving jaw shadow on the neck.

1. Implement `bezierWarp.ts` (4×4 Cubic Bézier surface FFD + 1D Cubic Bézier path deformer + `MultiPendulumChain`).
2. Implement `webglRenderer.ts` with WebGL2 Hardware Stencil Buffer masking (`sclera` → iris/highlights, `mouth_cavity` → tongue/teeth, `body_inner` → `neck_shadow`).
3. Enforce unified **`Body → Neck → Head` Forward Kinematics** (`evalBodyPoint` + `applyNeckDeform` + `liveHeadPivot`) on a high-density `16×36` torso/neck mesh to prevent head-neck detachment at large body tilts.
4. Keep eye deformation free of linear X/Y diagonal shear (`tiltShearY`), and implement authentic anime conventions:
   - **Translucent Brows Over Bangs** at `~68%` alpha
   - **Translucent Upper Lashes Over Bangs** at `~28%` alpha
   - **Dynamic Bangs Cast Shadow** on forehead (`u_mode == 3`)
5. Wire `physics.ts` with coupled Physics3 pendulum chains (hair mid/tip cascades, ahoge, articulated ears/headgear, 2D eye jelly X/Y, outer lash micro-wiggle, skirt, dangling ribbons, sleeves, and optional `tail` / `tail_*` S-wave tail, with legacy `whale_tail*` aliases still supported). For organic/white animal ears, use `head_fin_L/R` instead of `cat_ear_L/R` to get identical bounce without cyber LED cyan tinting; set `"bust": false` in `rig.json` for petite/flat-chested/loose-uniform rigs.
- Complete math, shader passes, and distortion pitfall fixes: [references/webgl2-rig-physics-anime.md](./references/webgl2-rig-physics-anime.md)

### Phase 3: Local ARKit 52 Face Tracking & Privacy Mode
1. Bundle MediaPipe Vision WASM + `face_landmarker.task` locally under `public/mediapipe/` (zero runtime CDN dependencies).
2. Apply per-channel **One-Euro Filter** (jitter-free when still, instant response on fast motion) + optional Web Audio microphone lip-sync.
3. Implement **Privacy Mode (point-cloud mode)**: hide raw RGB `<video>` and render a dark cyan/green facial landmark wireframe instead.
4. Always trigger UI telemetry sync immediately whenever `faceDetected` flips (never throttle boolean edge transitions behind a slow UI timer).

### Phase 4: Minimal Professional Studio UI (Desktop + Mobile)
1. Strictly follow **Material Design 3** surface tokens + **Apple HIG** frosted glass. Keep chrome ultra-clean: no redundant top-left logos, no verbose technical subtitles/badges, and no decorative colored dots inside expression pills.
2. Desktop (`>= 1024px`): floating top mode toolbar + left expressions & tracking dock + right tabbed inspector (`Params / Layers / Physics / Speak`) + bottom zoom/FPS pill.
3. Mobile (`< 1024px`): dedicated `MobileStudioChrome.tsx` with safe-area top bar, 6-tab MD3 bottom dock, non-blocking translucent bottom sheet (`max-height: 42dvh`, swipe-down dismiss, no backdrop dim), persistent mounted `<video>` container (visible as compact top-right PiP **only** when `telemetry.active`), gentle auto-framing lift (`panYOffset: 0.08–0.10`, `zoomAdd: 0`), and native multi-touch gestures (1-finger look-at/pan, 2-finger pinch-zoom/pan, double-tap reset).
- UI tokens, tracking architecture & mobile interaction checklist: [references/studio-ui-tracking-mobile.md](./references/studio-ui-tracking-mobile.md)

### Phase 5: Automated Visual QA & Showcase Verification
**Check artwork separately from mesh validity.** Compare the approved master, isolated pieces and live assembly. Hide the front panel to check the lining behind the body, then restore it. Sweep through intermediate poses and both extremes of lean, twist and arm lift. Reject gaps at either seam, lining drawn over skin, a collapsed opening, disappearing blush or a detached jaw shadow. Passing mesh checks alone does not establish visual fidelity.

1. Build with Vite (`base: './'`) and launch Playwright with WebGL enabled (`--use-gl=angle --use-angle=metal --enable-webgl --ignore-gpu-blocklist`).
2. Open `?char=<id>` (or `?pkg=owner/repo`), pre-set first-visit `localStorage` keys (`live2d-studio-tour-done`, `live2d-studio-bgm-consent`) so onboarding modals do not block clicks, stub optional `/api/presence` & `/api/iphone/status` routes on bare static servers, and capture + **visually inspect** screenshots (`read_file`) across:
   - Desktop `1440×900` (neutral, expressions, extreme head/body poses, wireframe)
   - Mobile `390×844` @ 2x touch (home, expression sheet open, dark mode tracking idle, active privacy PiP)
3. **Test each character separately.** Hold the torso still. Check neutral and yaw, pitch and roll independently at both limits. Isolate both arm sliders at ±0.5 and ±1. Then combine head motion, body lean and opposite arm movements. Inspect close-ups of the jaw and shoulder joins as well as the full silhouette. Check that tails stay attached to the waist, garments stay with the torso, hands keep contact and no second sleeve or prop appears. Repeat after any asset replacement. Require zero console errors, page errors and failed asset requests. Recheck eye shear, toolbar clearance and idle PiP.

### Phase 6: Self-Contained Packaging, Zero-Deploy `?pkg=` & Cloudflare Deployment
1. **Zero-deploy sharing (recommended for new characters)**: Publish a public GitHub repo using `Misakago/langcore-live2d-package-template` (`langcore.json` schema 1, `characters/<id>/pack.json` with `assetBase: "."`, `rig.json` with `parts/<id>.png`, `avatar.png`, `LICENSE.md`) and share `https://langcore-live2d-studio.togetherconsider.workers.dev/?pkg=<owner>/<repo>` (tracks `main`, or pin `@v1.0.0` for immutable jsDelivr caching).
2. **Self-contained bundle**: Delete `.DS_Store` inside `dist/`, refresh static handoff archive (`zip -qr`), and verify zero external CDN/font URLs.
3. **Cloudflare Workers Static Assets** (if self-hosting the full Studio): Configure `config/wrangler.jsonc` (`assets.directory` pointing at `dist/`, `not_found_handling: "single-page-application"`, current `compatibility_date`), run `npm run deploy`, then smoke-test the live URL (`/` + `rig.json` + a part PNG + `mediapipe/face_landmarker.task`) for `HTTP 200`.
- Packaging, QA scripts, demo recording & Cloudflare deploy commands: [references/packaging-qa-cloudflare.md](./references/packaging-qa-cloudflare.md)

## Optional suggestion: Community Workshop

The six phases above are the production workflow. Offering a workshop reply is a suggestion you can make after the user likes the result.

The workshop indexes characters made with this repo: https://github.com/Misakago/langcore-live2d-studio/discussions

When the user likes a running character (local demo or deployed URL), you may include a reply they can paste. Useful fields: character name, model or agent used, one link (demo, repo, or post), one still they have rights to share, and their name or handle for credit. One sentence pointing at the thread is enough. Post that reply only when they explicitly ask.

If a phase failed, suggest a Character remake issue: https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml

## Non-Negotiable Quality Gates

| Check | Requirement |
|---|---|
| **Self-containment** | `base: './'`, local `public/mediapipe/*`, system fonts only, zero external CDN calls |
| **Anatomy integrity** | Unified Body → Neck → Head motion, connected joints, continuous shaded hair behind moving faces, no diagonal eye shear |
| **Anime fidelity** | translucent brows (~68% alpha over bangs), translucent upper lashes (~28% alpha over bangs), dynamic bangs forehead shadow |
| **Studio minimalism** | Zero redundant top-left logo, zero verbose subtitles/badges, zero decorative dots in buttons |
| **Mobile ergonomics** | `100dvh`, `viewport-fit=cover`, non-blocking `42dvh` sheet, gentle `0.08–0.10` lift, idle PiP hidden (`1×1 opacity: 0`) |
| **Quality & Reference Proportions** | Always prioritize visual quality and exact reference proportions (`scleraW/faceW`, `irisW/scleraW`, upward iris tuck, under-eye makeup color/contour) over presets or speed; keep full native texture resolution (never downscale to `864×1152`) and verify neutral, L/R gaze, `happy`, and `wink` live side-by-side against the reference |
| **Security & hygiene** | Never store API keys in repo/scripts; scrub `.DS_Store` before zip/deploy |
