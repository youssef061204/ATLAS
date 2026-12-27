import sys
import time
from pathlib import Path

import numpy as np
import pytest
from atlas.runtime import Pipeline, Tracker, decode, input_shape, letterbox, suppress

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "training"))


def test_letterbox_and_decode_return_the_original_box():
    image = np.zeros((540, 960, 3), np.uint8)
    shape = input_shape(960, 540, 640)
    assert shape == (384, 640)
    tensor, (scale, left, top) = letterbox(image, shape)
    assert tensor.shape == (1, 3, 384, 640) and (left, top) == (0, 12)
    x1, y1, x2, y2 = 300, 150, 420, 240
    centre = [
        (x1 + x2) / 2 * scale + left,
        (y1 + y2) / 2 * scale + top,
        (x2 - x1) * scale,
        (y2 - y1) * scale,
    ]
    output = np.array(
        [[*centre, 0.1, 0.9], [*centre, 0.1, 0.8], [50, 50, 10, 10, 0.95, 0.01]], np.float32
    ).T[None]
    rows = decode(output, (scale, left, top), (960, 540), [1], 0.25)
    assert len(rows) == 1  # one duplicate suppressed, one box of another class left out
    assert rows[0] == pytest.approx([x1, y1, x2, y2, 0.9], abs=0.01)


def test_suppression_keeps_the_best_of_each_group():
    boxes = np.array([[0, 0, 10, 10], [1, 0, 11, 10], [50, 50, 60, 60]], float)
    assert list(suppress(boxes, np.array([0.5, 0.9, 0.7]), 0.7)) == [1, 2]


def test_tracker_keeps_an_identity_through_a_weak_detection():
    tracker, seen = Tracker("bytetrack"), []
    for step in range(8):
        score = 0.15 if step == 4 else 0.9
        rows = tracker.update(np.array([[10 + step, 10, 60 + step, 50, score]], np.float32))
        seen += [int(r[4]) for r in rows]
    assert len(seen) == 8 and len(set(seen)) == 1


def test_offline_pipeline_keeps_every_frame_in_order():
    seen = []
    report = Pipeline(
        lambda n, x: x * 2, lambda n, x: x + 1, lambda n, x: seen.append((n, int(x[0]))), size=2
    ).run(np.full(1, i) for i in range(50))
    assert seen == [(i, i * 2 + 1) for i in range(50)]
    assert (
        report["frames_dropped"] == 0 and max(d["max"] for d in report["queue_depth"].values()) <= 2
    )


def test_realtime_pipeline_drops_old_frames_instead_of_falling_behind():
    seen = []

    def slow(n, x):
        time.sleep(0.02)
        return x

    pipeline = Pipeline(slow, lambda n, x: x, lambda n, x: seen.append(n), size=2, realtime_fps=200)
    report = pipeline.run(np.zeros(1) for _ in range(100))
    assert (
        report["frames_dropped"] > 0 and report["frames_dropped"] + report["frames_finished"] == 100
    )
    assert seen == sorted(seen) and not set(seen) & set(pipeline.dropped)
    assert report["delay_ms"]["p95"] < 250


def test_pipeline_reports_a_failed_stage():
    def broken(n, x):
        raise ValueError("broken stage")

    with pytest.raises(ValueError, match="broken stage"):
        Pipeline(broken, lambda n, x: x, lambda n, x: None, size=1).run(
            np.zeros(1) for _ in range(20)
        )


def test_occlusion_share_by_hand():
    from evaluate import coverage

    # The second box is nearer (lower edge further down) and hides the right half of the first.
    assert coverage([(0, 0, 10, 10), (5, 0, 15, 20)]) == pytest.approx([0.5, 0.0])
    # Two overlapping nearer boxes must not be counted twice.
    assert coverage([(0, 0, 10, 10), (5, 0, 15, 20), (5, 0, 15, 30)])[0] == pytest.approx(0.5)
    assert coverage([(0, 0, 10, 10), (20, 0, 30, 20)]) == [0.0, 0.0]


def test_occlusion_slice_scoring_by_hand():
    from evaluate import score_slice

    # Vehicle 1 is half hidden by vehicle 2; vehicle 3 is clear; region 4 is ignored.
    boxes = [(0, 0, 10, 10), (5, 0, 10, 20), (40, 0, 10, 10)]
    truth = {
        "images": [{"id": 1}],
        "categories": [{"id": 1, "name": "vehicle"}],
        "annotations": [
            *[
                dict(id=i + 1, image_id=1, category_id=1, bbox=list(b), area=b[2] * b[3], iscrowd=0)
                for i, b in enumerate(boxes)
            ],
            dict(id=4, image_id=1, category_id=1, bbox=[100, 100, 50, 50], area=2500, iscrowd=1),
        ],
    }

    def found(box, score):
        return dict(image_id=1, category_id=1, bbox=list(box), score=score)

    predictions = [found(boxes[1], 0.9), found(boxes[2], 0.8), found((110, 110, 10, 10), 0.95)]
    hidden = score_slice(truth, predictions, "occluded")
    clear = score_slice(truth, predictions, "clear")
    assert (hidden["vehicles"], hidden["recall50"]) == (1, 0.0)
    # The detection inside the ignored region is neither right nor wrong.
    assert (clear["vehicles"], clear["recall50"]) == (2, 1.0) and clear["map50"] == pytest.approx(
        1.0
    )
    # A detection that matches nothing must lower precision in every slice.
    wrong = score_slice(truth, [*predictions, found((70, 0, 10, 10), 0.99)], "clear")
    assert wrong["map50"] < 1.0
