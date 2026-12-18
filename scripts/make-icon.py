"""Draws the Hermes Workstation icon: a dotted globe with one brass node, on the app's dark surface.
Run: python scripts/make-icon.py  ->  build/icon.ico and build/icon.png"""
import math
import os
from PIL import Image, ImageDraw

S = 1024            # drawing size; the ico sizes are scaled down from it
BG = (30, 29, 27)   # the app's dark warm surface
IVORY = (232, 228, 219)
TEAL = (126, 176, 176)
BRASS = (222, 178, 96)

def draw(nodes, dot, line, ring, bg):
    """One rendering. Small sizes get fewer, larger dots and a lighter plate, or they turn to grey mush on a dark taskbar."""
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img, 'RGBA')
    d.rounded_rectangle([40, 40, S - 40, S - 40], radius=210, fill=bg + (255,))
    cx = cy = S / 2
    R = 330
    tilt = math.radians(24)
    spin = math.radians(-28)
    pts = []
    for i in range(nodes):
        # Fibonacci lattice: an even spread of points on a sphere.
        y = 1 - 2 * (i + 0.5) / nodes
        r = math.sqrt(1 - y * y)
        a = i * math.pi * (3 - math.sqrt(5)) + spin
        x, z = math.cos(a) * r, math.sin(a) * r
        y, z = y * math.cos(tilt) - z * math.sin(tilt), y * math.sin(tilt) + z * math.cos(tilt)
        pts.append((x, y, z, i))
    front = [p for p in pts if p[2] > 0.05]
    # A few faint links between near neighbours, so it reads as a graph and not just a ball of dots.
    for a in front:
        if a[3] % 3:
            continue
        for b in sorted(front, key=lambda q: (a[0] - q[0]) ** 2 + (a[1] - q[1]) ** 2 + (a[2] - q[2]) ** 2)[1:3]:
            d.line([cx + a[0] * R, cy - a[1] * R, cx + b[0] * R, cy - b[1] * R], fill=IVORY + (70,), width=line)
    star = max(front, key=lambda p: p[2] - abs(p[0] - 0.28) - abs(p[1] - 0.22))
    for x, y, z, i in sorted(pts, key=lambda p: p[2]):
        if z < -0.35:
            continue  # the far side only adds clutter
        depth = (z + 1) / 2
        radius = dot * (0.45 + 0.75 * depth)
        px, py = cx + x * R, cy - y * R
        if (x, y, z, i) == star:
            d.ellipse([px - ring, py - ring, px + ring, py + ring], outline=BRASS + (240,), width=max(10, ring // 5))
            d.ellipse([px - ring * 0.52, py - ring * 0.52, px + ring * 0.52, py + ring * 0.52], fill=BRASS + (255,))
            continue
        d.ellipse([px - radius, py - radius, px + radius, py + radius], fill=(TEAL if i % 4 == 0 else IVORY) + (int(70 + 185 * depth ** 1.6),))
    return img


large = draw(nodes=110, dot=24, line=5, ring=62, bg=BG)
small = draw(nodes=34, dot=52, line=14, ring=110, bg=(46, 45, 42))

out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'build')
os.makedirs(out, exist_ok=True)
large.resize((512, 512), Image.LANCZOS).save(os.path.join(out, 'icon.png'))
small.resize((64, 64), Image.LANCZOS).save(os.path.join(out, 'icon-small.png'))
SMALL = [48, 32, 24, 16]
large.resize((256, 256), Image.LANCZOS).save(os.path.join(out, 'icon.ico'), sizes=[(256, 256), (128, 128), (64, 64)] + [(n, n) for n in SMALL],
                                             append_images=[large.resize((n, n), Image.LANCZOS) for n in (128, 64)] + [small.resize((n, n), Image.LANCZOS) for n in SMALL])
print('wrote', out)
