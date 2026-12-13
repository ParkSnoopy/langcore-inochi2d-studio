// Live WebGL2 character verification script: captures a zoomed 3x contact sheet
// (neutral eyes, neutral shoulders, gaze/head-turned eyes+shoulders, upper body)
// and fails on any console error, page error, or failed asset request.
// Usage: node scripts/verify-character-live.mjs <packId> <outSheet.png> [--url http://localhost:5173/]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const [packId, outSheet] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!packId || !outSheet) {
  console.error('Usage: node scripts/verify-character-live.mjs <packId> <outSheet.png> [--url http://localhost:5173/]');
  process.exit(2);
}

const url = flag('--url', 'http://localhost:5173/');
let displayName = packId;
const packPath = path.resolve('src', 'characters', packId, 'pack.json');
if (fs.existsSync(packPath)) {
  const pack = JSON.parse(fs.readFileSync(packPath, 'utf8'));
  displayName = pack?.i18n?.en?.name || packId;
}

const pyScript = `
import io, sys
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

url, display_name, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9222")
    ctx = b.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=3)
    page = ctx.new_page()
    errors, failed = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("requestfailed", lambda r: failed.append(r.url))

    page.goto(url, wait_until="networkidle")
    page.wait_for_timeout(1200)
    for _ in range(6):
        dlg = page.locator('[role="dialog"][aria-modal="true"]')
        if dlg.count() == 0:
            break
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        btns = page.locator('[role="dialog"][aria-modal="true"] button')
        if btns.count() > 0:
            btns.first.click()
            page.wait_for_timeout(300)

    btn = page.locator(f'button:has-text("{display_name}")').first
    if btn.count() == 0:
        raise RuntimeError(f"Character button not found for {display_name}")
    btn.click()
    page.wait_for_timeout(2400)

    # Neutral crops (center of 1440x900 stage is ~x=720)
    eyes_neutral = Image.open(io.BytesIO(page.screenshot(clip={"x": 650, "y": 150, "width": 140, "height": 85})))
    sh_neutral = Image.open(io.BytesIO(page.screenshot(clip={"x": 615, "y": 235, "width": 210, "height": 120})))
    upper_body = Image.open(io.BytesIO(page.screenshot(clip={"x": 540, "y": 80, "width": 360, "height": 340})))

    # Shift gaze & head pose by dragging on the canvas
    page.mouse.move(720, 320)
    page.mouse.down()
    page.mouse.move(820, 270, steps=8)
    page.wait_for_timeout(600)
    eyes_turned = Image.open(io.BytesIO(page.screenshot(clip={"x": 650, "y": 150, "width": 160, "height": 95})))
    sh_turned = Image.open(io.BytesIO(page.screenshot(clip={"x": 615, "y": 235, "width": 210, "height": 120})))
    page.mouse.up()
    ctx.close()

    if errors or failed:
        print("Console/page errors:", errors)
        print("Failed requests:", failed)
        sys.exit(1)

    # Assemble 2x2 contact sheet + upper body on right
    col_w = max(eyes_neutral.width, sh_neutral.width, eyes_turned.width, sh_turned.width)
    row1_h = max(eyes_neutral.height, eyes_turned.height)
    row2_h = max(sh_neutral.height, sh_turned.height)
    total_w = col_w * 2 + upper_body.width
    total_h = max(row1_h + row2_h, upper_body.height)
    sheet = Image.new("RGB", (total_w, total_h), (242, 245, 250))
    sheet.paste(eyes_neutral, (0, 0))
    sheet.paste(eyes_turned, (col_w, 0))
    sheet.paste(sh_neutral, (0, row1_h))
    sheet.paste(sh_turned, (col_w, row1_h))
    sheet.paste(upper_body, (col_w * 2, 0))
    sheet.save(out_path)
    print(f"Verified live WebGL2 render -> {out_path} ({sheet.size[0]}x{sheet.size[1]}, 0 errors)")
`;

const res = spawnSync(
  'uvx',
  ['--with', 'playwright', '--with', 'pillow', 'python', '-c', pyScript, url, displayName, path.resolve(outSheet)],
  { stdio: 'inherit' }
);
process.exit(res.status ?? 1);
