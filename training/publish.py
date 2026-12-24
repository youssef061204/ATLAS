"""Build the replay data behind /perception: `python training/publish.py CONFIG.json`

Footage scenes carry openly licensed video. Dataset scenes carry no footage, because UA-DETRAC's
terms do not clearly allow sharing it: only boxes, matches and scores computed from it.
Every box shown in the browser is a stored output of the named model on that exact frame.
"""
import json
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "training"))
OUT = ROOT / "frontend/public/perception"
CHUNK_S = 5
SHOW = 0.25  # confidence needed for a box to be drawn, the same for every model


def ffmpeg():
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        return "ffmpeg"


def footage(scene):
    """Decode the chosen part of a clip at display size."""
    video = cv2.VideoCapture(str(ROOT / scene["file"]))
    first, count, frames = int(scene["start"] * scene["fps"]), int(scene["seconds"] * scene["fps"]), []
    for number in range(first + count):
        ok, image = video.read()
        if not ok:
            break
        if number >= first:
            frames.append(cv2.resize(image, tuple(scene["size"]), interpolation=cv2.INTER_AREA))
    return frames


def encode(frames, fps, target):
    height, width = frames[0].shape[:2]
    # A key frame every half second keeps stepping and scrubbing quick.
    command = [ffmpeg(), "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{width}x{height}", "-r", str(fps),
               "-i", "-", "-an", "-c:v", "libx264", "-crf", "30", "-preset", "slow", "-g", str(fps // 2), "-pix_fmt", "yuv420p",
               "-movflags", "+faststart", str(target)]
    process = subprocess.Popen(command, stdin=subprocess.PIPE)
    for frame in frames:
        process.stdin.write(frame.tobytes())
    process.stdin.close()
    if process.wait():
        raise RuntimeError("ffmpeg failed")
    cv2.imwrite(str(target.with_name("poster.jpg")), frames[len(frames) // 2], [cv2.IMWRITE_JPEG_QUALITY, 78])


def overlap(a, b):
    """IoU of every box in a with every box in b (x1, y1, x2, y2)."""
    a, b = np.asarray(a, float).reshape(-1, 4), np.asarray(b, float).reshape(-1, 4)
    low, high = np.maximum(a[:, None, :2], b[None, :, :2]), np.minimum(a[:, None, 2:], b[None, :, 2:])
    shared = np.prod(np.clip(high - low, 0, None), axis=2)
    size = lambda r: np.prod(r[:, 2:] - r[:, :2], axis=1)
    return shared / (size(a)[:, None] + size(b)[None] - shared + 1e-9)


def pair(a, b, least=0.5):
    from scipy.optimize import linear_sum_assignment

    if not len(a) or not len(b):
        return {}
    score = overlap(a, b)
    rows, columns = linear_sum_assignment(-np.where(score >= least, score, 0))
    return {int(r): int(c) for r, c in zip(rows, columns) if score[r, c] >= least}


def runs(marks, shortest):
    """Stretches of consecutive frames, from {key: {frame: box}}."""
    for key, frames in marks.items():
        order = sorted(frames)
        start = 0
        for i in range(1, len(order) + 1):
            if i == len(order) or order[i] != order[i - 1] + 1:
                if i - start >= shortest:
                    yield key, order[start], order[i - 1], frames[order[start + (i - start) // 2]]
                start = i


def build(scene, models, tracker):
    from atlas.evaluation.vision import ignore_predictions
    from atlas.runtime import Detector, Tracker
    from evaluate import coverage

    folder = OUT / scene["id"]
    folder.mkdir(parents=True, exist_ok=True)
    truth = None
    if "file" in scene:
        frames = footage(scene)
        encode(frames, scene["fps"], folder / "clip.mp4")
    else:
        source = ROOT / scene["dataset"]
        table = json.loads((source / "frames.json").read_text())
        first = int(scene["start"] * scene["fps"])
        truth = table[first : first + int(scene["seconds"] * scene["fps"])]
        frames = [cv2.imread(str(source / f["filename"])) for f in truth]
    height, width = frames[0].shape[:2]

    stored = {}
    for model in models:
        detector, follow = Detector(ROOT / model["weights"], model["imgsz"], model.get("device", "cpu")), Tracker(tracker["kind"], **tracker["settings"])
        stored[model["id"]] = []
        for number, image in enumerate(frames):
            rows = follow.update(detector(image, tracker["floor"]), image)
            found = [dict(id=int(r[4]), confidence=float(r[5]), bbox=r[:4].tolist()) for r in rows if r[5] >= SHOW]
            if truth:
                found = ignore_predictions(truth[number]["objects"], found, truth[number]["ignored"])
            stored[model["id"]].append(found)

    events, chunks, totals = [], defaultdict(list), {m["id"]: Counter() for m in models}
    missed, false, extra = ({m["id"]: defaultdict(dict) for m in models} for _ in range(3))
    last = {m["id"]: {} for m in models}
    for number in range(len(frames)):
        frame = {"m": {}}
        objects = truth[number]["objects"] if truth else []
        boxes = [o["bbox"] for o in objects]
        hidden, seen = coverage(boxes) if boxes else [], [0] * len(boxes)
        for position, model in enumerate(models):
            key, found = model["id"], stored[model["id"]][number]
            matches = pair(boxes, [f["bbox"] for f in found]) if truth else {}
            right = set(matches.values())
            for row, column in matches.items():
                seen[row] |= 1 << position
                identity, track = objects[row]["id"], found[column]["id"]
                if last[key].get(identity, track) != track:
                    totals[key]["identity_switches"] += 1
                    events.append(dict(type="switch", model=key, frame=number, end=number, track=track, truth=identity, box=objects[row]["bbox"]))
                last[key][identity] = track
            if truth:
                totals[key].update(found=len(matches), missed=len(boxes) - len(matches), false=len(found) - len(matches))
                for row, o in enumerate(objects):
                    if row not in matches:
                        missed[key][o["id"]][number] = o["bbox"]
                for column, f in enumerate(found):
                    if column not in right:
                        false[key][f["id"]][number] = f["bbox"]
            frame["m"][key] = [[f["id"], *(round(v) for v in (f["bbox"][0], f["bbox"][1], f["bbox"][2] - f["bbox"][0], f["bbox"][3] - f["bbox"][1])),
                                round(f["confidence"] * 100), int(not truth or c in right)] for c, f in enumerate(found)]
        for one in models:
            for other in models:
                if one is not other:
                    a, b = stored[one["id"]][number], stored[other["id"]][number]
                    # The loosest sensible match: a box counts as "only one model" when the other has nothing near it.
                    both = pair([f["bbox"] for f in a], [f["bbox"] for f in b], 0.3)
                    for i, f in enumerate(a):
                        if i not in both:
                            extra[one["id"]][f["id"]][number] = f["bbox"]
        if truth:
            frame["g"] = [[o["id"], *(round(v) for v in (o["bbox"][0], o["bbox"][1], o["bbox"][2] - o["bbox"][0], o["bbox"][3] - o["bbox"][1])),
                           round(h * 100), s] for o, h, s in zip(objects, hidden, seen, strict=True)]
        chunks[number // (CHUNK_S * scene["fps"])].append(frame)
    second = scene["fps"]
    for model in models:
        key = model["id"]
        events += [dict(type="missed", model=key, frame=a, end=b, truth=k, box=box) for k, a, b, box in runs(missed[key], second)]
        events += [dict(type="false", model=key, frame=a, end=b, track=k, box=box) for k, a, b, box in runs(false[key], second // 2)]
        if not truth:
            events += [dict(type="only", model=key, frame=a, end=b, track=k, box=box) for k, a, b, box in runs(extra[key], second)]
    for e in events:
        x1, y1, x2, y2 = e.pop("box")
        e["box"] = [round(x1), round(y1), round(x2 - x1), round(y2 - y1)]
    events.sort(key=lambda e: e["frame"])
    for number, rows in chunks.items():
        (folder / f"{number:03d}.json").write_text(json.dumps(rows, separators=(",", ":")))
    paths = []
    if truth:
        # Every labelled path in the clip, thinned: it draws the road without showing the footage.
        lines = defaultdict(list)
        for f in truth[::5]:
            for o in f["objects"]:
                x1, _, x2, y2 = o["bbox"]
                lines[o["id"]].append([round((x1 + x2) / 2), round(y2)])
        paths = [line for line in lines.values() if len(line) > 3]
    meta = {k: scene[k] for k in ("id", "title", "place", "condition", "fps", "credit", "note", "plan") if k in scene} | dict(
        width=width, height=height, frames=len(frames), chunk_frames=CHUNK_S * scene["fps"], chunks=len(chunks),
        video="clip.mp4" if "file" in scene else None, ground_truth=bool(truth), paths=paths, events=events, totals=totals,
        vehicles={m["id"]: round(float(np.mean([len(f) for f in stored[m["id"]]])), 1) for m in models})
    (folder / "scene.json").write_text(json.dumps(meta, separators=(",", ":")))
    print(scene["id"], len(frames), "frames", {k: dict(v) for k, v in totals.items()}, Counter((e["type"], e["model"]) for e in events), flush=True)
    return {k: meta[k] for k in ("id", "title", "place", "condition", "ground_truth", "video", "vehicles")}


def main():
    from atlas.runtime import digest

    config = json.loads(Path(sys.argv[1]).read_text())
    only = set(sys.argv[2:])
    index_path = OUT / "index.json"
    scenes = {s["id"]: s for s in (json.loads(index_path.read_text())["scenes"] if only and index_path.exists() else [])}
    for scene in config["scenes"]:
        if not only or scene["id"] in only:
            scenes[scene["id"]] = build(scene, config["models"], config["tracker"])
    models = [{k: m[k] for k in ("id", "name", "about", "imgsz")} | {"weights_sha256": digest(ROOT / m["weights"])} for m in config["models"]]
    index_path.write_text(json.dumps(dict(
        schema="atlas-perception-1", generated_by="training/publish.py", show_confidence=SHOW, tracker=config["tracker"], models=models,
        scenes=[scenes[s["id"]] for s in config["scenes"] if s["id"] in scenes]), indent=1))


if __name__ == "__main__":
    main()
