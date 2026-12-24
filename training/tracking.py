"""Choose the tracker and its thresholds on validation footage only.

    python training/tracking.py tune WEIGHTS [--imgsz 640]

Every tracker sees identical, cached detections. The clips are the first 500 frames, at the full
25 fps, of five validation sequences covering sun, cloud, dusk, night and wet road.
"""
import argparse
import itertools
import json
import sys
import zipfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
CLIPS = ["MVI_20062", "MVI_40191", "MVI_40732", "MVI_40981", "MVI_63525"]
FRAMES = 500
FOLDER = ROOT / "datasets/tracking-validation"


def clips():
    """Extract the clips once. Returns {sequence: frames with annotations and file names}."""
    from atlas.evaluation.data import parse_detrac_csv

    result = {}
    with zipfile.ZipFile(ROOT / "datasets/ua-detrac-archives/ua_detrac_training_set.zip") as bundle:
        folders = {n.rstrip("/").split("_", 2)[2]: n for n in bundle.namelist() if n.endswith("/") and n.count("/") == 1}
        for sequence in CLIPS:
            target = FOLDER / sequence
            target.mkdir(parents=True, exist_ok=True)
            frames = parse_detrac_csv(ROOT / f"datasets/ua-detrac-yolo/annotations/{sequence}.csv", FRAMES)
            result[sequence] = [frames[i] for i in sorted(frames)]
            for frame in result[sequence]:
                if not (target / frame["filename"]).exists():
                    (target / frame["filename"]).write_bytes(bundle.read(folders[sequence] + frame["filename"]))
    return result


def evaluate(job):
    """Run one tracker setting over every clip and pool the official TrackEval scores."""
    import trackeval
    from atlas.evaluation.vision import ignore_predictions, tracking_input
    from atlas.runtime import Tracker

    name, kind, floor, settings, truth, detections = job
    metrics = [trackeval.metrics.HOTA(), trackeval.metrics.CLEAR(), trackeval.metrics.Identity()]
    scores = {m.get_name(): {} for m in metrics}
    for sequence, frames in truth.items():
        tracker, tracks = Tracker(kind, **settings), []
        for frame, rows in zip(frames, detections[sequence], strict=True):
            image = cv2.imread(str(FOLDER / sequence / frame["filename"])) if kind == "botsort" else None
            found = tracker.update(rows[rows[:, 4] >= floor], image)
            observed = [{"id": int(r[4]), "class": "car", "confidence": float(r[5]), "bbox": r[:4].tolist()} for r in found]
            tracks.append(ignore_predictions(frame["objects"], observed, frame["ignored"]))
        data = tracking_input(frames, tracks)
        for metric in metrics:
            scores[metric.get_name()][sequence] = metric.eval_sequence(data)
    total = {}
    for metric in metrics:
        total |= metric.combine_sequences(scores[metric.get_name()])
    return {"name": name, "tracker": kind, "detection_floor": floor, "settings": settings,
            **{k: round(float(np.mean(total[k])), 4) for k in ("HOTA", "DetA", "AssA", "IDF1", "MOTA", "IDSW", "Frag")}}


def tune(weights, imgsz):
    import torch
    from atlas.runtime import Detector, digest

    truth, cache = clips(), FOLDER / f"detections-{digest(weights)[:12]}-{imgsz}.npz"
    if not cache.exists():
        detector = Detector(weights, imgsz, "cuda" if torch.cuda.is_available() else "cpu")
        np.savez(cache, **{f"{s}/{i}": detector(cv2.imread(str(FOLDER / s / f["filename"])), 0.05)
                           for s, frames in truth.items() for i, f in enumerate(frames)})
    stored = np.load(cache)
    detections = {s: [stored[f"{s}/{i}"] for i in range(len(frames))] for s, frames in truth.items()}
    jobs = [("current: weak detections removed first", "bytetrack", 0.25, {}), ("weak detections kept", "bytetrack", 0.05, {})]
    for new, high, buffer, match in itertools.product((0.25, 0.4, 0.6), (0.25, 0.5), (30, 60), (0.8, 0.9)):
        if new >= high:
            jobs.append((f"new {new}, high {high}, buffer {buffer}, match {match}", "bytetrack", 0.05,
                         dict(new_track_thresh=new, track_high_thresh=high, track_buffer=buffer, match_thresh=match)))
    with ProcessPoolExecutor(6) as pool:
        rows = list(pool.map(evaluate, [(*j, truth, detections) for j in jobs]))
        best = max(rows, key=lambda r: r["HOTA"])
        # BoT-SORT adds camera-motion compensation, which reads every image, so it only gets the leading settings.
        extra = [("BoT-SORT, default", "botsort", 0.05, {}), ("BoT-SORT, best ByteTrack settings", "botsort", 0.05, best["settings"])]
        rows += list(pool.map(evaluate, [(*j, truth, detections) for j in extra]))
    rows.sort(key=lambda r: -r["HOTA"])
    out = ROOT / "artifacts/detector-finetune/tracker-selection.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(dict(weights_sha256=digest(weights), imgsz=imgsz, clips=CLIPS, frames_per_clip=FRAMES,
                                   selection="highest HOTA on validation clips", rows=rows), indent=1))
    for r in rows:
        print({k: r[k] for k in ("name", "tracker", "HOTA", "IDF1", "MOTA", "IDSW", "Frag")})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("step", choices=["tune"])
    parser.add_argument("weights")
    parser.add_argument("--imgsz", type=int, default=640)
    args = parser.parse_args()
    tune(args.weights, args.imgsz)
