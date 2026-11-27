#!/usr/bin/env python3
# -*- coding:utf-8 vi:ts=4:noexpandtab
"""
Adapter between Rpanion-server's "Image Quality" page and the OSMAutoDrone
image_analysis pipeline (https://github.com/OSMAutoDrone/image_analysis),
checked out as a git submodule in python/image_analysis.

It runs IQA.process() in analysis-only mode (skip_corrections=True): no
corrected images or CSV report are written, so the survey folder is left
untouched. Each defect the pipeline finds becomes a human-readable reason.

Usage:
  iqa_rpanion.py FOLDER [--exp-low 70] [--exp-high 160] [--blur-variance 40]
                        [--noise-sigma 5] [--sat-low 6] [--sat-high 30]
  iqa_rpanion.py --print-defaults

Any threshold not given keeps the value defined in image_analysis.

Output (newline-delimited JSON on stdout, read by server/imageQuality.js):
  {"type": "defaults", "thresholds": {...}}          (--print-defaults only)
  {"type": "progress", "done": 3, "total": 120, "file": "RPN...jpg"}
  {"type": "image", "file": "RPN...jpg", "ok": false, "reasons": [...], "metrics": {...}}
  {"type": "done"}
  {"type": "error", "message": "..."}
"""

import argparse
import json
import os
import sys

IQA_DIR = os.environ.get('RPANION_IQA_PATH',
                         os.path.join(os.path.dirname(os.path.abspath(__file__)), 'image_analysis'))
IMAGE_EXTENSIONS = ('.jpg', '.jpeg', '.png', '.tif', '.tiff', '.bmp')


def emit(obj):
    print(json.dumps(obj), flush=True)


def load_pipeline():
    if not os.path.isfile(os.path.join(IQA_DIR, 'IQA.py')):
        raise RuntimeError(f"image_analysis not found in {IQA_DIR}. "
                           "Run 'git submodule update --init' in the Rpanion-server folder.")
    sys.path.insert(0, IQA_DIR)
    sys.dont_write_bytecode = True  # keep the submodule checkout clean
    try:
        import IQA
        from analyse_tools import IQA_exposition, IQA_frequency, IQA_saturation
    except ImportError as e:
        raise RuntimeError(f"Missing Python module for image_analysis: {e.name}. "
                           "Install python3-opencv and python3-numpy.")
    return IQA, IQA_exposition, IQA_frequency, IQA_saturation


def thresholds(IQA, exp_mod, freq_mod):
    return {
        "expLow": IQA.EXP_LOW,
        "expHigh": IQA.EXP_HIGH,
        "blurVariance": freq_mod.BLUR_VARIANCE,
        "noiseSigma": freq_mod.NOISE_SIGMA,
        "satLow": IQA.SAT_LOW,
        "satHigh": IQA.SAT_HIGH,
    }


def apply_overrides(args, IQA, exp_mod, freq_mod, sat_mod):
    """IQA.py imports some thresholds by name, so set them on every module that reads them."""
    if args.exp_low is not None:
        IQA.EXP_LOW = exp_mod.EXP_LOW = args.exp_low
    if args.exp_high is not None:
        IQA.EXP_HIGH = exp_mod.EXP_HIGH = args.exp_high
    # target of the exposure correction applied before the frequency/saturation stages
    exp_mod.EXP_TARGET = (IQA.EXP_LOW + IQA.EXP_HIGH) / 2.0
    if args.blur_variance is not None:
        freq_mod.BLUR_VARIANCE = args.blur_variance
    if args.noise_sigma is not None:
        freq_mod.NOISE_SIGMA = args.noise_sigma
    if args.sat_low is not None:
        IQA.SAT_LOW = sat_mod.SAT_LOW = args.sat_low
    if args.sat_high is not None:
        IQA.SAT_HIGH = sat_mod.SAT_HIGH = args.sat_high
    sat_mod._SAT_TARGET = (IQA.SAT_LOW + IQA.SAT_HIGH) / 2.0


def describe(defect, m, t):
    """Turn a defect name from IQA.process() into a reason with the measured value."""
    if defect == "underexposed":
        return f"Underexposed: mean luminance {m['luminance']:.0f} < {t['expLow']:g}"
    if defect == "overexposed":
        return f"Overexposed: mean luminance {m['luminance']:.0f} > {t['expHigh']:g}"
    if defect == "blur":
        return f"Blurry: Laplacian variance {m['sharpness']:.1f} < {t['blurVariance']:g}"
    if defect == "noise":
        return f"Noisy: noise sigma {m['noise']:.2f} > {t['noiseSigma']:g}"
    if defect == "undersaturated":
        return f"Undersaturated: mean chroma {m['chroma']:.1f} < {t['satLow']:g}"
    if defect == "oversaturated":
        return f"Oversaturated: mean chroma {m['chroma']:.1f} > {t['satHigh']:g}"
    return defect


def main():
    p = argparse.ArgumentParser(description="Run image_analysis (IQA) on a folder for Rpanion-server")
    p.add_argument("folder", nargs="?")
    p.add_argument("--print-defaults", action="store_true", help="print image_analysis thresholds and exit")
    p.add_argument("--exp-low", type=float, help="min mean luminance (0-255)")
    p.add_argument("--exp-high", type=float, help="max mean luminance (0-255)")
    p.add_argument("--blur-variance", type=float, help="min Laplacian variance")
    p.add_argument("--noise-sigma", type=float, help="max noise sigma (grey levels)")
    p.add_argument("--sat-low", type=float, help="min mean LAB chroma")
    p.add_argument("--sat-high", type=float, help="max mean LAB chroma")
    args = p.parse_args()

    IQA, exp_mod, freq_mod, sat_mod = load_pipeline()
    import cv2

    if args.print_defaults:
        emit({"type": "defaults", "thresholds": thresholds(IQA, exp_mod, freq_mod)})
        return 0

    if not args.folder or not os.path.isdir(args.folder):
        emit({"type": "error", "message": f"Folder not found: {args.folder}"})
        return 1

    apply_overrides(args, IQA, exp_mod, freq_mod, sat_mod)
    t = thresholds(IQA, exp_mod, freq_mod)

    # same images as the page lists: files directly in the folder
    files = sorted(f for f in os.listdir(args.folder)
                   if f.lower().endswith(IMAGE_EXTENSIONS) and not f.startswith('.')
                   and os.path.isfile(os.path.join(args.folder, f)))
    total = len(files)
    emit({"type": "progress", "done": 0, "total": total})

    for i, f in enumerate(files):
        emit({"type": "progress", "done": i, "total": total, "file": f})
        img = cv2.imread(os.path.join(args.folder, f), cv2.IMREAD_COLOR)
        if img is None:
            emit({"type": "image", "file": f, "ok": False, "reasons": ["Unreadable image file"], "metrics": None})
            continue

        # The pipeline's verdict: exposition, then frequency, then saturation
        _, defects = IQA.process(img, skip_corrections=True)

        # Measured values for the reasons. Like IQA.process(), the frequency and
        # saturation stages see the image after the exposure correction.
        working = IQA.correct_exposition(img, [], skip_corrections=False)
        metrics = {
            "width": int(img.shape[1]),
            "height": int(img.shape[0]),
            "luminance": round(float(exp_mod.exp_analysis(img)), 1),
            "sharpness": round(freq_mod.f_sharpness(working), 1),
            "noise": round(freq_mod.f_noise(working), 2),
            "chroma": round(sat_mod.sat_analysis(working), 1),
            "defects": defects,
        }
        emit({"type": "image", "file": f, "ok": not defects,
              "reasons": [describe(d, metrics, t) for d in defects], "metrics": metrics})

    emit({"type": "progress", "done": total, "total": total})
    emit({"type": "done"})
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # the UI needs a message, not a silent exit
        emit({"type": "error", "message": str(e)})
        sys.exit(1)
