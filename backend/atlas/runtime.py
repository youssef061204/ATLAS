"""Detector runtimes with one preprocessing contract, and a bounded, staged video pipeline.

PyTorch, ONNX Runtime and OpenVINO all receive the same tensor and share the same decoding and
non-maximum suppression, so any difference between them comes from the network's execution alone.
"""

import hashlib
import json
import queue
import threading
import time
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np

VEHICLES = {"car", "motorcycle", "bus", "truck"}
CONTRACT = {
    "color": "RGB",
    "layout": "NCHW float32",
    "scale": "1/255",
    "resize": "bilinear, aspect ratio kept",
    "padding": "114, centred",
    "output": "[1, 4 + classes, anchors], xywh in input pixels",
}


def digest(path):
    """SHA-256 of a file, or of every file in a folder in name order."""
    path, value = Path(path), hashlib.sha256()
    for file in sorted(p for p in path.rglob("*") if p.is_file()) if path.is_dir() else [path]:
        value.update(file.read_bytes())
    return value.hexdigest()


def letterbox(image, shape):
    """Fit a BGR image inside (height, width). Returns the tensor and how to undo the resize."""
    height, width = image.shape[:2]
    scale = min(shape[0] / height, shape[1] / width)
    size = round(width * scale), round(height * scale)
    if size != (width, height):
        image = cv2.resize(image, size, interpolation=cv2.INTER_LINEAR)
    left, top = round((shape[1] - size[0]) / 2 - 0.1), round((shape[0] - size[1]) / 2 - 0.1)
    canvas = np.full((*shape, 3), 114, np.uint8)
    canvas[top : top + size[1], left : left + size[0]] = image
    tensor = canvas[:, :, ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255
    return tensor, (scale, left, top)


def input_shape(width, height, resolution, stride=32):
    """Smallest padded (height, width) whose longer side is the chosen resolution."""
    scale = resolution / max(width, height)
    return tuple(int(np.ceil(round(v * scale) / stride) * stride) for v in (height, width))


def suppress(boxes, scores, threshold):
    """Greedy non-maximum suppression; returns kept row numbers, best score first."""
    order, kept = np.argsort(-scores, kind="stable"), []
    area = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
    while len(order):
        i, order = order[0], order[1:]
        kept.append(i)
        low, high = (
            np.maximum(boxes[i, :2], boxes[order, :2]),
            np.minimum(boxes[i, 2:], boxes[order, 2:]),
        )
        shared = np.prod(np.clip(high - low, 0, None), axis=1)
        order = order[shared / (area[i] + area[order] - shared + 1e-9) <= threshold]
    return np.array(kept, dtype=int)


def decode(output, undo, size, classes, confidence, iou=0.7, limit=300):
    """Network output -> rows of x1, y1, x2, y2, score. Vehicle classes are merged into one."""
    rows = output[0].T
    scores = rows[:, [4 + c for c in classes]].max(axis=1)
    rows, scores = rows[scores > confidence], scores[scores > confidence]
    half = rows[:, 2:4] / 2
    boxes = np.concatenate([rows[:, :2] - half, rows[:, :2] + half], axis=1)
    kept = suppress(boxes, scores, iou)[:limit]
    scale, left, top = undo
    boxes = (boxes[kept] - [left, top, left, top]) / scale
    boxes[:, [0, 2]] = boxes[:, [0, 2]].clip(0, size[0])
    boxes[:, [1, 3]] = boxes[:, [1, 3]].clip(0, size[1])
    return np.concatenate([boxes, scores[kept, None]], axis=1).astype(np.float32)


class Detector:
    """One detector behind one interface: `.pt` runs in PyTorch, `.onnx` in ONNX Runtime, a folder in OpenVINO."""

    def __init__(self, weights, resolution=640, device="cpu", threads=None):
        self.path, self.resolution, self.device = Path(weights), resolution, device
        self.shape = None
        if self.path.is_dir():
            import openvino as ov

            self.runtime = "openvino"
            model = ov.Core().read_model(next(self.path.glob("*.xml")))
            options = {"PERFORMANCE_HINT": "LATENCY"} | (
                {"INFERENCE_NUM_THREADS": threads} if threads else {}
            )
            compiled = ov.compile_model(model, "CPU", options)
            self.shape = tuple(model.input().shape[2:])
            self.forward = lambda tensor: compiled(tensor)[0]
            self.names = json.loads((self.path / "manifest.json").read_text())["names"]
        elif self.path.suffix == ".onnx":
            import onnxruntime as ort

            self.runtime = "onnxruntime"
            options = ort.SessionOptions()
            options.intra_op_num_threads = threads or 0
            wanted = ["CUDAExecutionProvider"] if device != "cpu" else []
            providers = [p for p in wanted if p in ort.get_available_providers()] + [
                "CPUExecutionProvider"
            ]
            session = ort.InferenceSession(str(self.path), options, providers=providers)
            self.shape = tuple(session.get_inputs()[0].shape[2:])
            name = session.get_inputs()[0].name
            self.forward = lambda tensor: session.run(None, {name: tensor})[0]
            self.names = json.loads(self.path.with_suffix(".json").read_text())["names"]
        else:
            import torch
            from ultralytics import YOLO

            self.runtime = "pytorch"
            if threads:
                torch.set_num_threads(threads)
            source = YOLO(str(self.path))
            model = source.model.fuse().eval().to(device)
            self.names = {int(k): v for k, v in source.names.items()}

            def forward(tensor):
                with torch.inference_mode():
                    out = model(torch.from_numpy(tensor).to(device))
                return (out[0] if isinstance(out, (tuple, list)) else out).cpu().numpy()

            self.forward = forward
        self.classes = [int(i) for i, name in self.names.items() if name in VEHICLES]

    def __call__(self, image, confidence=0.25, iou=0.7):
        height, width = image.shape[:2]
        shape = self.shape or input_shape(width, height, self.resolution)
        tensor, undo = letterbox(image, shape)
        return decode(self.forward(tensor), undo, (width, height), self.classes, confidence, iou)


def export(weights, folder, shape, calibration=()):
    """Write ONNX FP32, OpenVINO FP32/FP16 and, with calibration images, INT8. Each has a manifest."""
    import openvino as ov
    import torch
    from ultralytics import YOLO

    weights, folder = Path(weights), Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    source = YOLO(str(weights))
    names = {int(k): v for k, v in source.names.items()}
    made = Path(
        source.export(format="onnx", imgsz=list(shape), dynamic=False, simplify=False, device="cpu")
    )
    onnx_path = folder / "model.onnx"
    made.replace(onnx_path)
    base = {
        "names": names,
        "input": [1, 3, *shape],
        "contract": CONTRACT,
        "source_sha256": digest(weights),
        "torch": torch.__version__,
        "openvino": ov.__version__,
    }
    onnx_path.with_suffix(".json").write_text(
        json.dumps(base | {"precision": "FP32", "sha256": digest(onnx_path)}, indent=1)
    )
    model = ov.convert_model(onnx_path)
    variants = {"openvino-fp32": (model, False), "openvino-fp16": (model, True)}
    if calibration:
        import nncf

        data = nncf.Dataset(list(calibration), lambda image: letterbox(image, shape)[0])
        # The last block turns features into pixel coordinates; rounding those to 8 bits ruins localisation.
        last = f".*model\\.{len(source.model.model) - 1}/(?!cv).*"
        variants["openvino-int8"] = (
            nncf.quantize(
                ov.convert_model(onnx_path),
                data,
                subset_size=len(calibration),
                preset=nncf.QuantizationPreset.MIXED,
                ignored_scope=nncf.IgnoredScope(patterns=[last], validate=False),
            ),
            False,
        )
    for name, (graph, half) in variants.items():
        target = folder / name
        target.mkdir(exist_ok=True)
        ov.save_model(graph, target / "model.xml", compress_to_fp16=half)
        (target / "manifest.json").write_text(
            json.dumps(
                base
                | {
                    "precision": name.split("-")[1].upper(),
                    "calibration_images": len(calibration) if "int8" in name else 0,
                },
                indent=1,
            )
        )
    return folder


class Tracker:
    """ByteTrack or BoT-SORT over detections that were already computed, so trackers can be compared fairly."""

    def __init__(self, kind="bytetrack", **changes):
        from ultralytics.trackers.bot_sort import BOTSORT
        from ultralytics.trackers.byte_tracker import BYTETracker
        from ultralytics.utils import ROOT, YAML

        settings = YAML.load(ROOT / f"cfg/trackers/{kind}.yaml") | changes | {"device": "cpu"}
        self.tracker = {"bytetrack": BYTETracker, "botsort": BOTSORT}[kind](
            SimpleNamespace(**settings)
        )
        self.tracker.reset_id()

    def update(self, detections, image=None):
        """Rows of x1, y1, x2, y2, score -> rows of x1, y1, x2, y2, id, score."""
        from ultralytics.engine.results import Boxes

        rows = np.concatenate([detections, np.zeros((len(detections), 1), np.float32)], axis=1)
        shape = image.shape[:2] if image is not None else (1, 1)
        tracks = self.tracker.update(Boxes(rows, shape), image)
        return np.asarray(tracks, dtype=np.float32).reshape(-1, 8)[:, :6]


@dataclass
class Stage:
    name: str
    work: object


class Pipeline:
    """decode -> detect -> track -> export, one thread each, joined by bounded queues.

    Offline, a full queue makes the stage before it wait, so every frame is processed and results repeat.
    In real time the reader never waits: when detection falls behind, the oldest waiting frame is
    dropped and counted, which keeps delay bounded instead of letting it grow.
    """

    def __init__(self, detect, track, sink, size=8, realtime_fps=None):
        self.stages = [Stage("detect", detect), Stage("track", track), Stage("export", sink)]
        self.queues = [queue.Queue(size) for _ in self.stages]
        self.fps, self.dropped = realtime_fps, []
        self.timings, self.depths, self.delay = defaultdict(list), defaultdict(list), []
        self.error = None

    def _put(self, position, item):
        target = self.queues[position]
        self.depths[self.stages[position].name].append(target.qsize())
        if position == 0 and self.fps and item is not None:
            while True:
                try:
                    return target.put_nowait(item)
                except queue.Full:
                    try:
                        self.dropped.append(target.get_nowait()[0])
                    except queue.Empty:
                        pass
        while self.error is None:
            try:
                return target.put(item, timeout=0.5)
            except queue.Full:
                continue

    def _run(self, position):
        stage, source = self.stages[position], self.queues[position]
        try:
            while self.error is None:
                try:
                    item = source.get(timeout=0.5)
                except queue.Empty:
                    continue
                if item is None:
                    break
                number, born, value = item
                start = time.perf_counter()
                value = stage.work(number, value)
                done = time.perf_counter()
                self.timings[stage.name].append((done - start) * 1000)
                if position + 1 < len(self.stages):
                    self._put(position + 1, (number, born, value))
                else:
                    self.delay.append((done - born) * 1000)
        except Exception as error:
            self.error = error
        finally:
            if position + 1 < len(self.stages):
                self._put(position + 1, None)

    def run(self, frames):
        threads = [
            threading.Thread(target=self._run, args=(i,), daemon=True)
            for i in range(len(self.stages))
        ]
        for thread in threads:
            thread.start()
        began, count, source = time.perf_counter(), 0, iter(frames)
        while self.error is None:
            start = time.perf_counter()
            image = next(source, None)
            if image is None:
                break
            self.timings["decode"].append((time.perf_counter() - start) * 1000)
            if self.fps:
                time.sleep(max(0, began + count / self.fps - time.perf_counter()))
            self._put(0, (count, time.perf_counter(), image))
            count += 1
        self._put(0, None)
        for thread in threads:
            thread.join()
        if self.error is not None:
            raise self.error
        seconds = time.perf_counter() - began

        def spread(values):
            return (
                {f"p{q}": round(float(np.percentile(values, q)), 2) for q in (50, 95)}
                if values
                else None
            )

        return {
            "mode": f"real time at {self.fps} fps" if self.fps else "offline, every frame",
            "frames_read": count,
            "frames_finished": len(self.delay),
            "frames_dropped": len(self.dropped),
            "seconds": round(seconds, 3),
            "fps": round(len(self.delay) / seconds, 2),
            "stage_ms": {name: spread(values) for name, values in self.timings.items()},
            "delay_ms": spread(self.delay),
            "queue_depth": {
                name: {"mean": round(float(np.mean(v)), 2), "max": int(max(v))}
                for name, v in self.depths.items()
            },
        }
