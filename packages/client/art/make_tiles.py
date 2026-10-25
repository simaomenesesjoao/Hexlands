"""Draws the terrain tile illustrations (public/tiles/*.png). Run: python3 packages/client/art/make_tiles.py

Each tile is a square illustration that the board clips to a hexagon. The middle of every
tile is kept calm because the number token sits there. (Harbour sail icons: make_sail_icons.py.)
"""
import math
import os
import random

from PIL import Image, ImageChops, ImageDraw, ImageFilter

S = 768  # drawn at 2x, saved at 384
OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'tiles')
CX, CY = S / 2, S * 0.54  # token sits just below the middle


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(top, bottom):
    img = Image.new('RGB', (S, S))
    d = ImageDraw.Draw(img)
    for y in range(S):
        d.line([(0, y), (S, y)], fill=lerp(top, bottom, y / S))
    return img.convert('RGBA')


def layer():
    return Image.new('RGBA', (S, S), (0, 0, 0, 0))


def shadow(img, shape_fn, blur=10, alpha=90, dx=8, dy=10):
    m = Image.new('L', (S, S), 0)
    shape_fn(ImageDraw.Draw(m), dx, dy)
    m = m.filter(ImageFilter.GaussianBlur(blur)).point(lambda v: int(v * alpha / 255))
    black = Image.new('RGBA', (S, S), (20, 25, 10, 255))
    img.paste(black, (0, 0), m)


def blotches(img, rng, colors, n, rmin, rmax, alpha):
    over = layer()
    d = ImageDraw.Draw(over)
    for _ in range(n):
        x, y, r = rng.uniform(0, S), rng.uniform(0, S), rng.uniform(rmin, rmax)
        c = rng.choice(colors)
        d.ellipse([x - r, y - r * 0.7, x + r, y + r * 0.7], fill=c + (alpha,))
    over = over.filter(ImageFilter.GaussianBlur(34))
    img.alpha_composite(over)


def finish(img, name, rng, grain=7, vignette=0.28):
    # soft vignette towards the corners
    v = Image.new('L', (S, S), 0)
    d = ImageDraw.Draw(v)
    d.ellipse([-S * 0.15, -S * 0.15, S * 1.15, S * 1.15], fill=255)
    v = v.filter(ImageFilter.GaussianBlur(S * 0.12))
    dark = Image.new('RGBA', (S, S), (0, 0, 0, int(255 * vignette)))
    img.paste(dark, (0, 0), ImageChops.invert(v))
    # grain
    noise = Image.effect_noise((S, S), 24).convert('L').point(lambda p: 128 + (p - 128) * grain // 24)
    noise = Image.merge('RGBA', (noise, noise, noise, Image.new('L', (S, S), 255)))
    rgb = ImageChops.add(img.convert('RGB'), noise.convert('RGB'), scale=1, offset=-128)
    rgb.resize((S // 2, S // 2), Image.LANCZOS).save(os.path.join(OUT, name), optimize=True)


def spots(rng, n, min_dist, avoid_center=True, margin=70):
    pts = []
    tries = 0
    while len(pts) < n and tries < 20000:
        tries += 1
        x, y = rng.uniform(margin, S - margin), rng.uniform(margin, S - margin)
        if avoid_center and ((x - CX) / (S * 0.24)) ** 2 + ((y - CY) / (S * 0.2)) ** 2 < 1:
            continue
        if any(math.hypot(x - px, y - py) < min_dist for px, py in pts):
            continue
        pts.append((x, y))
    return sorted(pts, key=lambda p: p[1])


# ------------------------------------------------------------------ forest
def pine(img, x, y, h, rng):
    w = h * 0.5
    shadow(img, lambda d, dx, dy: d.ellipse([x - w * 0.8 + dx, y - h * 0.06 + dy, x + w * 0.9 + dx, y + h * 0.1 + dy], fill=255), blur=8, alpha=110)
    d = ImageDraw.Draw(img)
    d.rectangle([x - h * 0.05, y - h * 0.16, x + h * 0.05, y], fill=(88, 56, 32))
    tone = rng.uniform(0.85, 1.1)
    dark = tuple(int(c * tone) for c in (24, 96, 44))
    mid = tuple(min(255, int(c * tone)) for c in (36, 128, 56))
    light = tuple(min(255, int(c * tone)) for c in (88, 176, 84))
    for i in range(4):
        top = y - h + i * h * 0.22
        bot = top + h * 0.42
        half = w * (0.42 + i * 0.17)
        d.polygon([(x, top), (x + half, bot), (x - half, bot)], fill=dark)
        d.polygon([(x, top), (x - half, bot), (x - half * 0.05, bot)], fill=mid)
        d.polygon([(x, top + h * 0.03), (x - half * 0.7, bot - h * 0.02), (x - half * 0.3, bot - h * 0.02)], fill=light)


def forest(rng):
    img = gradient((70, 168, 76), (38, 122, 56))
    blotches(img, rng, [(96, 190, 90), (30, 110, 50), (120, 200, 100)], 26, 30, 90, 70)
    for x, y in spots(rng, 16, 118, margin=46):
        pine(img, x, y + 70, rng.uniform(150, 215), rng)
    finish(img, 'wood.png', rng)


# ------------------------------------------------------------------- hills
def brick_pile(img, x, y, s, rng):
    shadow(img, lambda d, dx, dy: d.ellipse([x - s * 1.5 + dx, y - s * 0.2 + dy, x + s * 1.6 + dx, y + s * 0.6 + dy], fill=255), blur=8, alpha=120)
    d = ImageDraw.Draw(img)
    rows = 4
    for r in range(rows):
        n = rows - r
        for k in range(n):
            bx = x + (k - (n - 1) / 2) * s * 1.05
            by = y - r * s * 0.52
            tone = rng.randint(-14, 14)
            base = (196 + tone, 84 + tone // 2, 46)
            d.rounded_rectangle([bx - s * 0.5, by - s * 0.5, bx + s * 0.5, by], radius=int(s * 0.07), fill=base, outline=(112, 44, 22), width=3)
            d.rectangle([bx - s * 0.44, by - s * 0.46, bx + s * 0.44, by - s * 0.36], fill=(226, 130, 84))


def hills(rng):
    img = gradient((236, 134, 78), (200, 90, 44))
    blotches(img, rng, [(250, 160, 100), (176, 70, 36), (226, 120, 66)], 24, 40, 110, 70)
    d = ImageDraw.Draw(img)
    for i, (yy, c1, c2) in enumerate([(0.22, (214, 106, 56), (240, 150, 92)), (0.40, (206, 98, 50), (236, 140, 84)), (0.78, (196, 88, 44), (230, 128, 74))]):
        pts = [(0, S)]
        for x in range(0, S + 24, 24):
            pts.append((x, S * yy + math.sin(x / 120 + i * 2) * 26))
        pts.append((S, S))
        over = layer()
        od = ImageDraw.Draw(over)
        od.polygon(pts, fill=c1 + (110,))
        od.line(pts[1:-1], fill=c2 + (200,), width=6)
        img.alpha_composite(over.filter(ImageFilter.GaussianBlur(1.5)))
    for x, y in [(150, 200), (630, 560), (610, 170)]:  # clay pits
        d.ellipse([x - 50, y - 20, x + 50, y + 22], fill=(150, 62, 30, 255))
        d.ellipse([x - 40, y - 14, x + 40, y + 14], fill=(120, 48, 24, 255))
    for x, y, s in [(130, 600, 52), (640, 215, 46), (610, 640, 40)]:
        brick_pile(img, x, y, s, rng)
    finish(img, 'brick.png', rng)


# ----------------------------------------------------------------- pasture
def sheep(img, x, y, s, rng):
    shadow(img, lambda d, dx, dy: d.ellipse([x - s * 0.9 + dx, y + s * 0.38 + dy, x + s * 0.9 + dx, y + s * 0.62 + dy], fill=255), blur=6, alpha=110)
    d = ImageDraw.Draw(img)
    for lx in (-0.42, 0.28):
        d.rounded_rectangle([x + lx * s - s * 0.07, y + s * 0.2, x + lx * s + s * 0.07, y + s * 0.55], radius=4, fill=(60, 52, 48))
    d.ellipse([x + s * 0.5, y - s * 0.28, x + s * 0.92, y + s * 0.2], fill=(72, 62, 58))
    d.ellipse([x + s * 0.46, y - s * 0.32, x + s * 0.64, y - s * 0.12], fill=(50, 44, 40))
    d.ellipse([x + s * 0.72, y - s * 0.12, x + s * 0.8, y - s * 0.04], fill=(240, 240, 240))
    for ox, oy, r in [(-0.5, 0.05, 0.3), (-0.2, -0.15, 0.36), (0.15, -0.14, 0.36), (0.42, 0.04, 0.3), (-0.1, 0.12, 0.36), (0.2, 0.12, 0.34), (-0.36, 0.2, 0.26)]:
        d.ellipse([x + (ox - r) * s, y + (oy - r) * s, x + (ox + r) * s, y + (oy + r) * s], fill=(222, 226, 226))
    for ox, oy, r in [(-0.5, 0.0, 0.28), (-0.2, -0.2, 0.34), (0.15, -0.2, 0.34), (0.4, 0.0, 0.28), (-0.1, 0.06, 0.34), (0.2, 0.06, 0.32)]:
        d.ellipse([x + (ox - r) * s, y + (oy - r) * s, x + (ox + r) * s, y + (oy + r) * s], fill=(252, 252, 250))


def pasture(rng):
    img = gradient((186, 232, 92), (132, 190, 52))
    blotches(img, rng, [(206, 242, 120), (110, 170, 44), (170, 220, 80)], 28, 30, 100, 70)
    d = ImageDraw.Draw(img)
    for _ in range(90):  # grass tufts
        x, y = rng.uniform(20, S - 20), rng.uniform(20, S - 20)
        for k in (-8, 0, 8):
            d.line([(x + k, y), (x + k * 1.6, y - rng.uniform(14, 26))], fill=(88, 150, 36), width=4)
    for _ in range(46):  # flowers
        x, y = rng.uniform(30, S - 30), rng.uniform(30, S - 30)
        c = rng.choice([(255, 255, 255), (255, 232, 110), (255, 190, 210)])
        d.ellipse([x - 6, y - 6, x + 6, y + 6], fill=c)
        d.ellipse([x - 2, y - 2, x + 2, y + 2], fill=(240, 170, 40))
    for fx in range(150, 640, 58):  # little fence
        d.rounded_rectangle([fx, 640, fx + 12, 700], radius=3, fill=(150, 104, 62))
    d.rounded_rectangle([140, 652, 650, 664], radius=4, fill=(176, 126, 78))
    d.rounded_rectangle([140, 676, 650, 688], radius=4, fill=(176, 126, 78))
    for x, y, s in [(150, 250, 120), (590, 260, 110), (580, 610, 100), (170, 540, 96)]:
        sheep(img, x, y, s, rng)
    finish(img, 'sheep.png', rng)


# ------------------------------------------------------------------- wheat
def stalk(img, x, y, h, rng, lean):
    d = ImageDraw.Draw(img)
    tx, ty = x + lean, y - h
    d.line([(x, y), (tx, ty)], fill=(196, 150, 44), width=6)
    for i in range(7):
        t = 0.45 + i * 0.075
        px, py = x + (tx - x) * t, y + (ty - y) * t
        for side in (-1, 1):
            gx, gy = px + side * 12, py - 12
            d.ellipse([gx - 8, gy - 16, gx + 8, gy + 8], fill=(238, 188, 54), outline=(176, 124, 24), width=2)
    d.ellipse([tx - 8, ty - 22, tx + 8, ty + 4], fill=(244, 198, 62), outline=(176, 124, 24), width=2)
    for k in (-1, 0, 1):  # awns
        d.line([(tx, ty - 18), (tx + k * 14, ty - 56)], fill=(214, 164, 40), width=3)


def wheat(rng):
    img = gradient((250, 212, 96), (232, 168, 44))
    blotches(img, rng, [(255, 226, 120), (216, 150, 36), (244, 196, 72)], 24, 40, 110, 70)
    d = ImageDraw.Draw(img)
    for i in range(-6, 18):  # furrows
        x0 = i * 60
        d.line([(x0, S), (x0 + 330, 0)], fill=(226, 166, 52, 255), width=6)
        d.line([(x0 + 16, S), (x0 + 346, 0)], fill=(252, 224, 128, 255), width=3)
    for x, y in spots(rng, 15, 96, margin=50):
        shadow(img, lambda dd, dx, dy, x=x, y=y: dd.ellipse([x - 26 + dx, y - 6 + dy, x + 30 + dx, y + 12 + dy], fill=255), blur=6, alpha=90)
        for k in (-18, 0, 18):
            stalk(img, x + k, y + abs(k) * 0.2, rng.uniform(110, 170), rng, k * 0.5)
    finish(img, 'wheat.png', rng)


# ------------------------------------------------------------------- ore
def peak(img, x, base, w, h, rng):
    d = ImageDraw.Draw(img)
    shadow(img, lambda dd, dx, dy: dd.polygon([(x - w * 0.5 + dx, base + dy), (x + w * 0.9 + dx, base + dy), (x + w * 0.4 + dx, base + 26 + dy), (x - w * 0.4 + dx, base + 26 + dy)], fill=255), blur=10, alpha=100)
    apex = (x, base - h)
    d.polygon([apex, (x + w / 2, base), (x - w / 2, base)], fill=(118, 122, 126))
    d.polygon([apex, (x - w / 2, base), (x - w * 0.06, base)], fill=(160, 164, 168))
    d.polygon([apex, (x + w * 0.02, base), (x + w * 0.22, base - h * 0.3)], fill=(92, 96, 102))
    snow = h * 0.34
    zig = [(x, base - h), (x + w * 0.11, base - h + snow * 0.85), (x + w * 0.05, base - h + snow * 0.7), (x - w * 0.02, base - h + snow), (x - w * 0.08, base - h + snow * 0.75), (x - w * 0.13, base - h + snow * 0.9)]
    d.polygon(zig, fill=(246, 248, 250))
    d.polygon([zig[0], zig[1], zig[2], (x, base - h + snow * 0.4)], fill=(206, 214, 224))


def boulder(img, x, y, r, rng):
    shadow(img, lambda d, dx, dy: d.ellipse([x - r + dx, y - r * 0.2 + dy, x + r * 1.1 + dx, y + r * 0.5 + dy], fill=255), blur=6, alpha=110)
    d = ImageDraw.Draw(img)
    d.ellipse([x - r, y - r * 0.8, x + r, y + r * 0.35], fill=(128, 132, 136))
    d.ellipse([x - r * 0.85, y - r * 0.75, x + r * 0.35, y + r * 0.05], fill=(176, 180, 184))
    d.ellipse([x - r * 0.55, y - r * 0.6, x - r * 0.05, y - r * 0.3], fill=(214, 218, 222))


def ore(rng):
    img = gradient((196, 200, 204), (150, 154, 158))
    blotches(img, rng, [(214, 218, 222), (130, 134, 140), (176, 180, 186)], 24, 30, 90, 80)
    for x, base, w, h in [(150, 330, 250, 230), (630, 300, 240, 210), (400, 150, 220, 130)]:
        peak(img, x, base, w, h, rng)
    for x, y, r in [(110, 640, 70), (230, 690, 48), (650, 640, 64), (560, 700, 40), (400, 710, 30)]:
        boulder(img, x, y, r, rng)
    d = ImageDraw.Draw(img)
    for _ in range(26):  # ore flecks
        x, y = rng.uniform(30, S - 30), rng.uniform(400, S - 30)
        if abs(x - CX) < 150 and abs(y - CY) < 130:
            continue
        r = rng.uniform(5, 10)
        d.polygon([(x, y - r), (x + r, y), (x, y + r), (x - r, y)], fill=rng.choice([(236, 244, 255), (196, 220, 244), (255, 230, 160)]))
    finish(img, 'ore.png', rng)


# ----------------------------------------------------------------- desert
def cactus(img, x, y, h, rng):
    shadow(img, lambda d, dx, dy: d.ellipse([x - h * 0.2 + dx, y - 6 + dy, x + h * 0.7 + dx, y + 18 + dy], fill=255), blur=8, alpha=100)
    d = ImageDraw.Draw(img)
    w = h * 0.2
    d.rounded_rectangle([x - w / 2, y - h, x + w / 2, y], radius=int(w / 2), fill=(76, 156, 80))
    d.line([(x - w / 2, y - h * 0.4), (x - w * 1.6, y - h * 0.4), (x - w * 1.6, y - h * 0.68)], fill=(76, 156, 80), width=int(w * 0.8), joint='curve')
    d.line([(x + w / 2, y - h * 0.3), (x + w * 1.6, y - h * 0.3), (x + w * 1.6, y - h * 0.58)], fill=(76, 156, 80), width=int(w * 0.8), joint='curve')
    for cx_, cy_ in [(x - w * 1.6, y - h * 0.68), (x + w * 1.6, y - h * 0.58)]:
        d.ellipse([cx_ - w * 0.4, cy_ - w * 0.4, cx_ + w * 0.4, cy_ + w * 0.4], fill=(76, 156, 80))
    d.rounded_rectangle([x - w * 0.34, y - h * 0.96, x - w * 0.12, y - 8], radius=6, fill=(122, 192, 112))
    d.rounded_rectangle([x + w * 0.1, y - h * 0.94, x + w * 0.2, y - 8], radius=4, fill=(52, 120, 60))


def desert(rng):
    img = gradient((246, 232, 186), (224, 200, 142))
    blotches(img, rng, [(252, 242, 206), (210, 184, 124), (238, 220, 168)], 22, 40, 120, 70)
    for i, (yy, c1, c2) in enumerate([(0.3, (222, 196, 136), (252, 238, 196)), (0.62, (214, 186, 124), (250, 232, 184)), (0.86, (206, 176, 114), (246, 226, 176))]):
        pts = [(0, S)]
        for x in range(0, S + 24, 24):
            pts.append((x, S * yy + math.sin(x / 150 + i * 1.7) * 34))
        pts.append((S, S))
        over = layer()
        od = ImageDraw.Draw(over)
        od.polygon(pts, fill=c1 + (120,))
        od.line(pts[1:-1], fill=c2 + (230,), width=8)
        img.alpha_composite(over.filter(ImageFilter.GaussianBlur(2)))
    d = ImageDraw.Draw(img)
    cactus(img, 160, 330, 210, rng)
    cactus(img, 600, 640, 150, rng)
    for x, y, r in [(620, 260, 34), (180, 640, 30)]:  # rocks
        d.ellipse([x - r, y - r * 0.6, x + r, y + r * 0.4], fill=(176, 146, 100))
        d.ellipse([x - r * 0.8, y - r * 0.55, x + r * 0.2, y - r * 0.05], fill=(206, 178, 130))
    for x, y in [(330, 700), (470, 150), (96, 480)]:  # dry bushes
        for k in range(7):
            a = -math.pi / 2 + (k - 3) * 0.35
            d.line([(x, y), (x + math.cos(a) * 46, y + math.sin(a) * 46)], fill=(150, 112, 62), width=5)
    finish(img, 'desert.png', rng)


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for fn, seed in [(forest, 1), (hills, 2), (pasture, 3), (wheat, 4), (ore, 5), (desert, 6)]:
        fn(random.Random(seed))
    print('wrote', sorted(os.listdir(OUT)))
