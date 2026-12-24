"""Compare detectors on UA-DETRAC with the project's own evaluation code.

    python training/evaluate.py prepare
    python training/evaluate.py run NAME WEIGHTS [--set test|night|rain|final] [--imgsz 640]
    python training/evaluate.py slices

The headline set is the three original test sequences. They are all dry daytime footage, so
two night and two rain sequences from the official test archive were added. They were chosen
from one frame each, before any detector had been run on them.
"""
import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
CONDITIONS = {"final": ["MVI_40901", "MVI_39501", "MVI_39311", "MVI_40711"], "night": ["MVI_40772", "MVI_40793"], "rain": ["MVI_40864", "MVI_40892"]}
SMALL = 32 * 32  # COCO's small-object limit, in source pixels
OCCLUDED = 0.3  # share of a vehicle's box covered by boxes of vehicles nearer the camera


def folder(name):
    return ROOT / "datasets" if name == "test" else ROOT / "datasets/detrac-conditions" / name


def prepare(name):
    from atlas.evaluation import data

    data.DATASETS, data.DETRAC_SEQUENCES = folder(name), {"test": CONDITIONS[name]}
    data.prepare_detrac()


def run(name, weights, dataset, imgsz):
    os.environ["ATLAS_MODEL"] = str(Path(weights).resolve())
    from atlas.evaluation import vision

    vision.DATASETS = folder(dataset)
    result = vision.evaluate_vision(
        resolution=imgsz, variant=f"finetune-{name}-{dataset}",
        training="none; pretrained weights" if "pretrained" in name else "fine-tuned on UA-DETRAC training sequences; see training/detrac.py")
    print(json.dumps(result))


def coverage(boxes):
    """Share of each box hidden behind boxes whose lower edge is nearer the camera."""
    import numpy as np

    out = []
    for i, (x1, y1, x2, y2) in enumerate(boxes):
        mask = np.zeros((max(int(y2 - y1), 1), max(int(x2 - x1), 1)), bool)
        for j, (a1, b1, a2, b2) in enumerate(boxes):
            if j != i and b2 > y2:
                mask[max(int(b1 - y1), 0):max(int(b2 - y1), 0), max(int(a1 - x1), 0):max(int(a2 - x1), 0)] = True
        out.append(mask.mean())
    return out


def score_slice(truth, predictions, part):
    """Score one slice. Vehicles outside it are ignored, together with the detections that match them."""
    import contextlib
    import copy
    import io

    from pycocotools.coco import COCO
    from pycocotools.cocoeval import COCOeval

    truth, groups, count = copy.deepcopy(truth), {}, 0
    for a in truth["annotations"]:
        if not a["iscrowd"]:
            groups.setdefault(a["image_id"], []).append(a)
    for group in groups.values():
        boxes = [(x, y, x + w, y + h) for x, y, w, h in (a["bbox"] for a in group)]
        for a, share in zip(group, coverage(boxes), strict=True):
            small = a["bbox"][2] * a["bbox"][3] < SMALL
            chosen = {"all": True, "occluded": share >= OCCLUDED, "clear": share < OCCLUDED, "small": small}[part]
            count += chosen
            a["ignore"] = not chosen
    # COCO scores unmatched detections by their own area, so only the ignore mark can be used here.
    with contextlib.redirect_stdout(io.StringIO()):
        coco = COCO()
        coco.dataset = truth
        coco.createIndex()
        evaluator = COCOeval(coco, coco.loadRes(copy.deepcopy(predictions)), "bbox")
        evaluator.params.areaRng, evaluator.params.areaRngLbl = [[0, 1e10]], ["all"]
        prepare_truth = evaluator._prepare

        def keep_marks():
            marks = {a["id"]: a.get("ignore") or a["iscrowd"] for a in truth["annotations"]}
            prepare_truth()
            for rows in evaluator._gts.values():
                for row in rows:
                    row["ignore"] = int(marks[row["id"]])

        evaluator._prepare = keep_marks
        evaluator.evaluate()
        evaluator.accumulate()
    precision = evaluator.eval["precision"][:, :, 0, 0, 2]
    return dict(vehicles=count, map50=float(precision[0].mean()), map50_95=float(precision.mean()),
                recall50=float(evaluator.eval["recall"][0, 0, 0, 2]))


def slices():
    rows = []
    for dataset in ("test", *CONDITIONS):
        for output in sorted((folder(dataset) / "evaluation-runs").glob(f"detrac-test-finetune-*-{dataset}-*")):
            if not (output / "coco-predictions.json").exists():
                continue
            truth = json.loads((output / "coco-ground-truth.json").read_text())
            predictions = json.loads((output / "coco-predictions.json").read_text())
            for part in ("all", "occluded", "clear", "small"):
                rows.append(dict(run=output.name, dataset=dataset, part=part, **score_slice(truth, predictions, part)))
                print(rows[-1])
    (ROOT / "artifacts/detector-finetune").mkdir(parents=True, exist_ok=True)
    (ROOT / "artifacts/detector-finetune/slices.json").write_text(json.dumps(dict(
        occluded_share=OCCLUDED, small_area_px=SMALL, note="Occlusion is estimated from overlapping boxes; the dataset has no occlusion labels.",
        rows=rows), indent=1))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("step", choices=["prepare", "run", "slices"])
    parser.add_argument("name", nargs="?")
    parser.add_argument("weights", nargs="?")
    parser.add_argument("--set", dest="dataset", choices=["test", *CONDITIONS], default="test")
    parser.add_argument("--imgsz", type=int, default=640)
    args = parser.parse_args()
    if args.step == "prepare":
        for name in [args.name] if args.name else CONDITIONS:
            prepare(name)
    elif args.step == "slices":
        slices()
    elif args.name and args.weights:
        run(args.name, args.weights, args.dataset, args.imgsz)
    else:
        parser.error("Give a name and a weights file")
