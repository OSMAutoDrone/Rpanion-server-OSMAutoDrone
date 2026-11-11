#!/usr/bin/env python3
# -*- coding:utf-8 vi:ts=4:noexpandtab
"""
Image quality check for Rpanion-server's "Image Quality" page.

Usage: imagequality.py FOLDER [--min-sharpness-pct 50] [--dark-mean 40]
                              [--bright-mean 215] [--clip-pct 5] [--require-gps]

Output contract (newline-delimited JSON on stdout) - any replacement
analysis script only has to print these lines:
  {"type": "progress", "done": 3, "total": 120, "file": "RPN...jpg"}   (file optional)
  {"type": "image", "file": "RPN...jpg", "ok": false, "reasons": ["Blurry: ..."], "metrics": {...}}
  {"type": "done"}
  {"type": "error", "message": "..."}          (fatal error)

Checks done here (numpy + Pillow only, both preinstalled on Raspberry Pi OS):
  - sharpness: variance of the Laplacian on a 1024px-wide greyscale copy,
    compared to the folder median (scene content changes the absolute value)
  - exposure: mean brightness and % of clipped dark / bright pixels
  - GPS EXIF tag present (optional)
  - file can be decoded at all
"""

import argparse
import json
import os
import sys

try:
    import numpy as np
    from PIL import Image
except ImportError as e:  # pragma: no cover - depends on the host
    print(json.dumps({"type": "error", "message": f"Missing Python module: {e.name}. Install python3-numpy and python3-pil."}), flush=True)
    sys.exit(1)

IMAGE_EXTENSIONS = ('.jpg', '.jpeg', '.png', '.tif', '.tiff')
ANALYSIS_WIDTH = 1024
GPS_IFD = 0x8825


def emit(obj):
    print(json.dumps(obj), flush=True)


def has_gps(img):
    try:
        gps = img.getexif().get_ifd(GPS_IFD)
    except Exception:
        return False
    if not gps or 2 not in gps or 4 not in gps:
        return False
    try:
        # an un-fixed GPS usually writes 0,0
        return any(float(x) != 0 for x in list(gps[2]) + list(gps[4]))
    except (TypeError, ValueError):
        return True


def measure(path):
    with Image.open(path) as img:
        width, height = img.size
        gps = has_gps(img)
        # JPEG draft mode decodes at 1/2..1/8 scale: much faster on a Pi
        if img.format == 'JPEG':
            img.draft('L', (ANALYSIS_WIDTH, int(ANALYSIS_WIDTH * height / max(width, 1))))
        grey = img.convert('L')
    if grey.width != ANALYSIS_WIDTH:
        grey = grey.resize((ANALYSIS_WIDTH, max(1, round(grey.height * ANALYSIS_WIDTH / grey.width))), Image.BILINEAR)
    a = np.asarray(grey, dtype=np.float32)
    lap = a[:-2, 1:-1] + a[2:, 1:-1] + a[1:-1, :-2] + a[1:-1, 2:] - 4.0 * a[1:-1, 1:-1]
    return {
        "width": width,
        "height": height,
        "gps": gps,
        "sharpness": round(float(lap.var()), 1),
        "brightness": round(float(a.mean()), 1),
        "dark_pct": round(100.0 * float((a <= 5).sum()) / a.size, 2),
        "bright_pct": round(100.0 * float((a >= 250).sum()) / a.size, 2),
    }


def main():
    p = argparse.ArgumentParser(description="Check the quality of the images in a folder")
    p.add_argument("folder")
    p.add_argument("--min-sharpness-pct", type=float, default=50.0,
                   help="blurry if sharpness is below this %% of the folder median")
    p.add_argument("--dark-mean", type=float, default=40.0, help="too dark if mean brightness (0-255) is below this")
    p.add_argument("--bright-mean", type=float, default=215.0, help="too bright if mean brightness (0-255) is above this")
    p.add_argument("--clip-pct", type=float, default=5.0, help="bad exposure if more than this %% of pixels are clipped")
    p.add_argument("--require-gps", action="store_true", help="fail images without a GPS EXIF position")
    args = p.parse_args()

    if not os.path.isdir(args.folder):
        emit({"type": "error", "message": f"Folder not found: {args.folder}"})
        return 1

    files = sorted(f for f in os.listdir(args.folder)
                   if f.lower().endswith(IMAGE_EXTENSIONS) and not f.startswith('.')
                   and os.path.isfile(os.path.join(args.folder, f)))
    total = len(files)
    emit({"type": "progress", "done": 0, "total": total})
    results = []
    for i, f in enumerate(files):
        try:
            results.append((f, measure(os.path.join(args.folder, f)), None))
        except Exception as e:  # corrupt / truncated image
            results.append((f, None, str(e) or e.__class__.__name__))
        emit({"type": "progress", "done": i + 1, "total": total, "file": f})

    sharp = sorted(m["sharpness"] for _, m, _ in results if m)
    median_sharp = sharp[len(sharp) // 2] if sharp else None
    blur_limit = median_sharp * args.min_sharpness_pct / 100.0 if median_sharp else None

    for f, m, err in results:
        reasons = []
        if err:
            reasons.append(f"Unreadable file: {err}")
        else:
            if blur_limit is not None and m["sharpness"] < blur_limit:
                reasons.append(f"Blurry: sharpness {m['sharpness']:.0f} < {blur_limit:.0f} "
                               f"({args.min_sharpness_pct:.0f}% of folder median {median_sharp:.0f})")
            if m["brightness"] < args.dark_mean:
                reasons.append(f"Too dark: mean brightness {m['brightness']:.0f} < {args.dark_mean:.0f}")
            elif m["dark_pct"] > args.clip_pct:
                reasons.append(f"Underexposed: {m['dark_pct']:.1f}% of pixels black (max {args.clip_pct:g}%)")
            if m["brightness"] > args.bright_mean:
                reasons.append(f"Too bright: mean brightness {m['brightness']:.0f} > {args.bright_mean:.0f}")
            elif m["bright_pct"] > args.clip_pct:
                reasons.append(f"Overexposed: {m['bright_pct']:.1f}% of pixels white (max {args.clip_pct:g}%)")
            if args.require_gps and not m["gps"]:
                reasons.append("No GPS position in EXIF")
        emit({"type": "image", "file": f, "ok": not reasons, "reasons": reasons, "metrics": m})

    emit({"type": "done"})
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # the UI needs a message, not a silent exit
        emit({"type": "error", "message": str(e)})
        sys.exit(1)
