"""Fine-tune YOLO on UA-DETRAC, split by camera site.

    .venv/Scripts/python training/detrac.py convert
    datasets/.gpu-venv/Scripts/python training/detrac.py train NAME [--imgsz 640] [--aug default]

The official test archive is never opened here, so no test frame can reach training or validation.
"""
import argparse
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "datasets/ua-detrac-yolo"
ARCHIVE = ROOT / "datasets/ua-detrac-archives/ua_detrac_training_set.zip"

# Fixed before training, from one frame of each sequence. Each line is one camera site,
# held out whole: neighbouring clips share a background and even the same parked cars.
VALIDATION = {
    "day, sunny": ["MVI_20011", "MVI_20012", "MVI_20051", "MVI_20052", "MVI_20061",
                   "MVI_20062", "MVI_20063", "MVI_20064", "MVI_20065"],
    "wet road": ["MVI_40131", "MVI_63521", "MVI_63525"],
    "night": ["MVI_40981"],
    "dusk": ["MVI_40732", "MVI_40751"],
    "day, cloudy": ["MVI_40191", "MVI_40192"],
}
STRIDE = {"train": 10, "val": 20}  # footage is 25 fps, so neighbouring frames are near copies
# The evaluation keeps COCO's car, motorcycle, bus and truck. Calling the merged vehicle
# class "car" lets the fine-tuned model run through exactly the same evaluation code.
NAMES = {0: "car"}
AUGMENTATION = {
    "default": {},
    "plain": dict(mosaic=0.0, hsv_h=0.0, hsv_s=0.0, hsv_v=0.0, scale=0.0, translate=0.0, erasing=0.0),
    "strong": dict(hsv_v=0.7, hsv_s=0.9, scale=0.7),
}


def convert():
    import cv2
    import numpy as np

    sys.path.insert(0, str(ROOT / "backend"))
    from atlas.evaluation.data import DETRAC_SEQUENCES, parse_detrac_csv

    held = {s for group in VALIDATION.values() for s in group}
    counts = {}
    with zipfile.ZipFile(ARCHIVE) as bundle:
        names = set(bundle.namelist())
        folders = sorted(n for n in names if n.endswith("/") and n.count("/") == 1)
        sequences = {f.rstrip("/").split("_", 2)[2]: f for f in folders}
        if held - set(sequences) or set(sequences) & set(DETRAC_SEQUENCES["test"]):
            raise ValueError("Split does not match the training archive")
        for sequence, folder in sequences.items():
            split = "val" if sequence in held else "train"
            for kind in ("images", "labels"):
                (DATA / kind / split).mkdir(parents=True, exist_ok=True)
            table = DATA / "annotations" / f"{sequence}.csv"
            table.parent.mkdir(exist_ok=True)
            table.write_bytes(bundle.read(folder + "annotations.csv"))
            boxes = written = 0
            for number, frame in sorted(parse_detrac_csv(table).items()):
                if number % STRIDE[split] or folder + frame["filename"] not in names:
                    continue
                raw = bundle.read(folder + frame["filename"])
                w, h = frame["width"], frame["height"]
                if frame["ignored"]:
                    # Vehicles here are unlabelled. Grey them out so they are not learned as background.
                    image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
                    keep = image.copy()
                    for x1, y1, x2, y2 in frame["ignored"]:
                        image[max(int(y1), 0):int(np.ceil(y2)), max(int(x1), 0):int(np.ceil(x2))] = 114
                    for o in frame["objects"]:
                        x1, y1, x2, y2 = (max(int(v), 0) for v in o["bbox"])
                        image[y1:y2, x1:x2] = keep[y1:y2, x1:x2]
                    raw = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 95])[1].tobytes()
                lines = []
                for o in frame["objects"]:
                    x1, y1, x2, y2 = np.clip(np.array(o["bbox"]) / [w, h, w, h], 0, 1)
                    lines.append(f"0 {(x1 + x2) / 2:.6f} {(y1 + y2) / 2:.6f} {x2 - x1:.6f} {y2 - y1:.6f}")
                stem = f"{sequence}_{number:06d}"
                (DATA / "images" / split / f"{stem}.jpg").write_bytes(raw)
                (DATA / "labels" / split / f"{stem}.txt").write_text("\n".join(lines))
                written, boxes = written + 1, boxes + len(lines)
            counts[sequence] = dict(split=split, frames=written, boxes=boxes)
    (DATA / "data.yaml").write_text(
        f"path: {DATA.as_posix()}\ntrain: images/train\nval: images/val\nnames:\n  0: {NAMES[0]}\n")
    (DATA / "split.json").write_text(json.dumps(dict(validation=VALIDATION, stride=STRIDE, sequences=counts), indent=1))
    for split in ("train", "val"):
        rows = [c for c in counts.values() if c["split"] == split]
        print(split, len(rows), "sequences", sum(r["frames"] for r in rows), "frames", sum(r["boxes"] for r in rows), "boxes")


def train(name, imgsz, aug, epochs, seed, model, resume=False):
    from ultralytics import YOLO

    if resume:
        YOLO(str(ROOT / f"datasets/detector-runs/{name}/weights/last.pt")).train(resume=True)
        return

    YOLO(str(ROOT / model)).train(
        data=str(DATA / "data.yaml"), project=str(ROOT / "datasets/detector-runs"), name=name, exist_ok=False,
        imgsz=imgsz, epochs=epochs, seed=seed, batch=16, workers=2, device=0, patience=10, close_mosaic=5,
        plots=False, **AUGMENTATION[aug])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("step", choices=["convert", "train"])
    parser.add_argument("name", nargs="?")
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--aug", choices=AUGMENTATION, default="default")
    parser.add_argument("--epochs", type=int, default=30)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--model", default="yolo11n.pt")
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    if args.step == "convert":
        convert()
    elif args.name:
        train(args.name, args.imgsz, args.aug, args.epochs, args.seed, args.model, args.resume)
    else:
        parser.error("Name the run")
