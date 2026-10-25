"""Draws the harbour sail icons (public/tiles/sail-*.png), in the flat style of ui.webp.

Run: python3 packages/client/art/make_sail_icons.py

It can also draw flat ui.webp-style tiles (make_tile), which are not used: the board uses the
illustrated tiles from make_tiles.py.

Tiles are square; the board clips them to a pointy-top hexagon, so only the middle ~87% of the
width shows. The terrain icon sits in the upper third and the number token covers the middle.
"""
import math
import os

from PIL import Image, ImageDraw, ImageFilter

S = 768  # drawn at 2x, saved at 384
OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'tiles')

FACE = {
    'wood': (70, 144, 67),
    'sheep': (154, 180, 60),
    'wheat': (241, 196, 76),
    'brick': (205, 96, 51),
    'ore': (179, 182, 178),
    'desert': (214, 206, 154),
}


def shade(c, k):
    """k < 0 darkens, k > 0 lightens."""
    return tuple(int(v + (255 - v) * k) if k > 0 else int(v * (1 + k)) for v in c[:3])


def tile(face):
    img = Image.new('RGBA', (S, S), face + (255,))
    # very soft light from the top-left, like the reference
    glow = Image.new('L', (S, S), 0)
    ImageDraw.Draw(glow).ellipse([-S * 0.2, -S * 0.3, S * 0.9, S * 0.7], fill=60)
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.15))
    img.paste(Image.new('RGBA', (S, S), shade(face, 0.25) + (255,)), (0, 0), glow)
    return img


def tuft(d, x, y, color, s=1.0):
    for ang, ln in [(-0.55, 34), (-0.15, 46), (0.25, 40), (0.6, 30)]:
        d.line([(x, y), (x + math.sin(ang) * ln * s, y - math.cos(ang) * ln * s)], fill=color, width=int(7 * s))


def save(img, name, size=S // 2):
    img.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, name), optimize=True)


# ---------------------------------------------------------------- icons
# Each icon is drawn centred on (x, y) with scale s; `ink` is the outline colour and
# `fill`/`light` the body colours, so the same shapes serve the tiles and the harbour sails.

def icon_tree(d, x, y, s, fill, light, ink):
    w = 4
    d.rectangle([x - 9 * s, y + 40 * s, x + 9 * s, y + 70 * s], fill=ink)
    for i, (top, half) in enumerate([(-72, 34), (-40, 50), (-8, 66)]):
        poly = [(x, y + top * s), (x + half * s, y + (top + 52) * s), (x - half * s, y + (top + 52) * s)]
        d.polygon(poly, fill=fill, outline=ink, width=int(w * s))
        d.line([(x, y + (top + 6) * s), (x - half * 0.55 * s, y + (top + 44) * s)], fill=light, width=int(5 * s))


def icon_sheep(d, x, y, s, fill, light, ink):
    for lx in (-38, -16, 18, 38):
        d.rounded_rectangle([x + (lx - 6) * s, y + 20 * s, x + (lx + 6) * s, y + 56 * s], radius=int(4 * s), fill=ink)
    blobs = [(-44, -6, 26), (-20, -22, 28), (8, -22, 28), (34, -8, 26), (-30, 12, 26), (0, 12, 28), (28, 12, 24)]
    for ox, oy, r in blobs:  # outline pass
        d.ellipse([x + (ox - r - 4) * s, y + (oy - r - 4) * s, x + (ox + r + 4) * s, y + (oy + r + 4) * s], fill=ink)
    for ox, oy, r in blobs:
        d.ellipse([x + (ox - r) * s, y + (oy - r) * s, x + (ox + r) * s, y + (oy + r) * s], fill=fill)
    d.ellipse([x + 46 * s, y - 34 * s, x + 86 * s, y + 6 * s], fill=ink)
    d.ellipse([x + 50 * s, y - 30 * s, x + 82 * s, y + 2 * s], fill=light)
    d.ellipse([x + 44 * s, y - 34 * s, x + 60 * s, y - 18 * s], fill=ink)


def icon_rocks(d, x, y, s, fill, light, ink):
    for ox, oy, rx, ry in [(-36, 6, 32, 24), (8, -14, 34, 26), (40, 10, 30, 22), (-4, 18, 32, 22), (-24, -22, 24, 18)]:
        d.ellipse([x + (ox - rx) * s, y + (oy - ry) * s, x + (ox + rx) * s, y + (oy + ry) * s], fill=fill, outline=ink, width=int(5 * s))
        d.ellipse([x + (ox - rx * 0.5) * s, y + (oy - ry * 0.6) * s, x + (ox + rx * 0.1) * s, y + (oy - ry * 0.1) * s], fill=light)


def icon_bricks(d, x, y, s, fill, light, ink):
    bw, bh = 46, 22
    for row, n in enumerate([2, 3, 2]):
        for k in range(n):
            bx = x + (k - (n - 1) / 2) * (bw + 6) * s
            by = y + (row - 1) * (bh + 6) * s
            d.rounded_rectangle([bx - bw / 2 * s, by - bh / 2 * s, bx + bw / 2 * s, by + bh / 2 * s], radius=int(4 * s), fill=fill, outline=ink, width=int(4 * s))
            d.line([(bx - bw * 0.35 * s, by - bh * 0.18 * s), (bx + bw * 0.2 * s, by - bh * 0.18 * s)], fill=light, width=int(3 * s))


def icon_wheat(d, x, y, s, fill, light, ink):
    for lean in (-26, 0, 26):
        bx, by = x + lean * 0.4 * s, y + 70 * s
        tx, ty = x + lean * s, y - 50 * s
        d.line([(bx, by), (tx, ty)], fill=ink, width=int(6 * s))
        for i in range(5):
            t = 0.35 + i * 0.13
            px, py = bx + (tx - bx) * t, by + (ty - by) * t
            for side in (-1, 1):
                gx, gy = px + side * 11 * s, py - 6 * s
                d.ellipse([gx - 9 * s, gy - 15 * s, gx + 9 * s, gy + 9 * s], fill=fill, outline=ink, width=int(4 * s))
        d.ellipse([tx - 9 * s, ty - 22 * s, tx + 9 * s, ty + 4 * s], fill=fill, outline=ink, width=int(4 * s))


def icon_cactus(d, x, y, s, fill, light, ink):
    def bar(pts, w):
        d.line(pts, fill=ink, width=int((w + 8) * s), joint='curve')
        for p in (pts[0], pts[-1]):
            d.ellipse([p[0] - (w + 8) / 2 * s, p[1] - (w + 8) / 2 * s, p[0] + (w + 8) / 2 * s, p[1] + (w + 8) / 2 * s], fill=ink)
        d.line(pts, fill=fill, width=int(w * s), joint='curve')
        for p in (pts[0], pts[-1]):
            d.ellipse([p[0] - w / 2 * s, p[1] - w / 2 * s, p[0] + w / 2 * s, p[1] + w / 2 * s], fill=fill)
    bar([(x - 40 * s, y - 20 * s), (x - 40 * s, y + 6 * s), (x - 10 * s, y + 6 * s)], 18)
    bar([(x + 40 * s, y - 34 * s), (x + 40 * s, y - 8 * s), (x + 10 * s, y - 8 * s)], 18)
    bar([(x, y - 62 * s), (x, y + 64 * s)], 30)
    d.line([(x - 6 * s, y - 50 * s), (x - 6 * s, y + 56 * s)], fill=light, width=int(5 * s))


def icon_paw(d, x, y, s, fill, light, ink):  # not used on tiles; kept for a generic "any" sail
    pass


TILE_ICON = {
    'wood': (icon_tree, (54, 128, 56), (96, 170, 84), (38, 96, 42)),
    'sheep': (icon_sheep, (250, 250, 246), (210, 210, 206), (120, 124, 120)),
    'wheat': (icon_wheat, (232, 176, 56), (250, 214, 110), (176, 122, 30)),
    'brick': (icon_bricks, (246, 214, 196), (255, 240, 232), (160, 64, 30)),
    'ore': (icon_rocks, (240, 241, 238), (255, 255, 255), (130, 134, 132)),
    'desert': (icon_cactus, (110, 168, 86), (150, 200, 120), (64, 118, 56)),
}


def pebbles(d, face, pts):
    for x, y, r in pts:
        d.ellipse([x - r, y - r * 0.6, x + r, y + r * 0.6], fill=shade(face, -0.18))
        d.ellipse([x - r * 0.6, y - r * 0.5, x + r * 0.2, y - r * 0.05], fill=shade(face, 0.2))


def make_tile(name):
    face = FACE[name]
    img = tile(face)
    d = ImageDraw.Draw(img)
    fn, fill, light, ink = TILE_ICON[name]
    ix, iy = S / 2, S * 0.27
    # icon drop shadow
    sh = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    fn(ImageDraw.Draw(sh), ix + 6, iy + 8, 1.8, (0, 0, 0, 70), (0, 0, 0, 70), (0, 0, 0, 70))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(6)))
    fn(d, ix, iy, 1.8, fill, light, ink)
    if name in ('wood', 'sheep', 'wheat'):
        for x in (S * 0.24, S * 0.76):
            tuft(d, x, S * 0.39, shade(face, -0.2), 1.1)
    elif name == 'brick':
        pebbles(d, face, [(S * 0.24, S * 0.38, 22), (S * 0.77, S * 0.37, 20)])
    elif name == 'ore':
        pebbles(d, face, [(S * 0.22, S * 0.36, 20), (S * 0.79, S * 0.38, 24)])
    elif name == 'desert':
        pebbles(d, face, [(S * 0.75, S * 0.4, 18)])
        d.line([(S * 0.66, S * 0.44), (S * 0.8, S * 0.41), (S * 0.86, S * 0.45)], fill=(150, 110, 70), width=8)
    save(img, f'{name}.png')


def make_sail_icon(name):
    """Dark single-colour icon for the harbour sails."""
    img = Image.new('RGBA', (240, 240), (0, 0, 0, 0))
    fn = {'wood': icon_tree, 'sheep': icon_sheep, 'wheat': icon_wheat, 'brick': icon_bricks, 'ore': icon_rocks}[name]
    ink = (92, 58, 40, 255)
    fn(ImageDraw.Draw(img), 120 - (16 if name == 'sheep' else 0), 120, 1.25, ink, (150, 110, 90, 255), ink)
    img.resize((120, 120), Image.LANCZOS).save(os.path.join(OUT, f'sail-{name}.png'), optimize=True)


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for n in ('wood', 'sheep', 'wheat', 'brick', 'ore'):
        make_sail_icon(n)
    print('wrote', sorted(os.listdir(OUT)))
