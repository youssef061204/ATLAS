import type { Found, Frame, Labelled, Scene } from "./data";

export const CYAN = "#62c8dc";
export const AMBER = "#f3ad3d";
const WHITE = "#f2f0eb";
export type Layers = {
  boxes: boolean;
  truth: boolean;
  trails: boolean;
  scores: boolean;
};
export type Selected = { model: string; track: number } | null;
type View = {
  scene: Scene;
  frame: number;
  at: (n: number) => Frame | null;
  left: string;
  right: string;
  divider: number;
  layers: Layers;
  selected: Selected;
  hover: Selected;
  dpr: number;
};

export function hit(rows: Found[] | undefined, x: number, y: number) {
  return (rows ?? [])
    .filter(
      (r) =>
        x >= r[1] - 4 &&
        x <= r[1] + r[3] + 4 &&
        y >= r[2] - 4 &&
        y <= r[2] + r[4] + 4,
    )
    .sort((a, b) => a[3] * a[4] - b[3] * b[4])[0];
}

export function path(
  at: View["at"],
  model: string,
  track: number,
  from: number,
  to: number,
) {
  const points: [number, number][] = [];
  for (let n = Math.max(0, from); n <= to; n++) {
    const row = at(n)?.m[model]?.find((r) => r[0] === track);
    if (row) points.push([row[1] + row[3] / 2, row[2] + row[4]]);
  }
  return points;
}

function line(
  g: CanvasRenderingContext2D,
  points: [number, number][],
  colour: string,
  width: number,
  alpha: number,
) {
  if (points.length < 2) return;
  g.globalAlpha = alpha;
  g.strokeStyle = colour;
  g.lineWidth = width;
  g.beginPath();
  points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
  g.globalAlpha = 1;
}

function side(
  g: CanvasRenderingContext2D,
  view: View,
  now: Frame,
  model: string,
  colour: string,
  from: number,
  to: number,
  unit: number,
) {
  const { scene, layers, selected, hover } = view;
  g.save();
  g.beginPath();
  g.rect(from, 0, to - from, scene.height);
  g.clip();
  const rows = now.m[model] ?? [];
  if (layers.trails)
    for (const r of rows)
      line(
        g,
        path(view.at, model, r[0], view.frame - scene.fps * 1.2, view.frame),
        colour,
        1.5 * unit,
        0.55,
      );
  if (selected?.model === model)
    line(
      g,
      path(view.at, model, selected.track, 0, scene.frames),
      colour,
      2.5 * unit,
      0.95,
    );
  if (layers.boxes)
    for (const [id, x, y, w, h, score, right] of rows) {
      const active = selected?.model === model && selected.track === id;
      const near = hover?.model === model && hover.track === id;
      g.strokeStyle = colour;
      g.lineWidth = (active ? 3 : near ? 2.4 : 1.5) * unit;
      g.setLineDash(right ? [] : [5 * unit, 4 * unit]);
      g.strokeRect(x, y, w, h);
      g.setLineDash([]);
      if (active) {
        g.fillStyle = colour;
        g.globalAlpha = 0.16;
        g.fillRect(x, y, w, h);
        g.globalAlpha = 1;
      }
      if (layers.scores || active || near) {
        const label =
          layers.scores && !active && !near ? `${score}` : `${id}  ${score}%`;
        g.font = `500 ${11.5 * unit}px ${getComputedStyle(document.body).getPropertyValue("--font-plex-mono") || "monospace"}`;
        const wide = g.measureText(label).width + 8 * unit;
        const top = y > 17 * unit ? y - 16 * unit : y + h;
        g.fillStyle = colour;
        g.fillRect(x - 0.75 * unit, top, wide, 16 * unit);
        g.fillStyle = "#101112";
        g.fillText(label, x + 3.5 * unit, top + 12 * unit);
      }
    }
  g.restore();
}

function labels(
  g: CanvasRenderingContext2D,
  rows: Labelled[],
  unit: number,
  fill: boolean,
) {
  for (const [, x, y, w, h] of rows) {
    if (fill) {
      g.fillStyle = "rgba(242,240,235,0.09)";
      g.fillRect(x, y, w, h);
    }
    g.strokeStyle = WHITE;
    g.globalAlpha = 0.75;
    g.lineWidth = unit;
    g.strokeRect(x, y, w, h);
    g.globalAlpha = 1;
  }
}

export function draw(canvas: HTMLCanvasElement, view: View) {
  const g = canvas.getContext("2d");
  if (!g) return;
  const { scene } = view;
  const scale = canvas.width / scene.width;
  const unit = view.dpr / scale;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.clearRect(0, 0, scene.width, scene.height);
  g.lineJoin = "round";
  if (!scene.video) {
    // No footage: every labelled path in the clip, drawn faintly, shows where the road is.
    for (const points of scene.paths)
      line(g, points, "#8f9a9e", 7 * unit, 0.07);
    for (const points of scene.paths) line(g, points, "#8f9a9e", unit, 0.22);
  }
  const now = view.at(view.frame);
  if (!now) return;
  if (view.layers.truth && now.g) labels(g, now.g, unit, !scene.video);
  const cut = view.divider * scene.width;
  side(g, view, now, view.left, CYAN, 0, cut, unit);
  side(g, view, now, view.right, AMBER, cut, scene.width, unit);
}

/** Bird's-eye view. The road plane is estimated from lane markings, so distances are approximate. */
export function plan(canvas: HTMLCanvasElement, view: View) {
  const { plan: road } = view.scene;
  const g = canvas.getContext("2d");
  if (!g || !road) return;
  const { width, height } = canvas;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, width, height);
  // The road runs left to right.
  const sx = width / road.length;
  const sy = height / road.width;
  g.strokeStyle = "rgba(255,255,255,0.10)";
  g.lineWidth = view.dpr;
  for (let y = 3.5; y < road.width; y += 3.5) {
    g.setLineDash([3 * sx, 6 * sx]);
    g.beginPath();
    g.moveTo(0, y * sy);
    g.lineTo(width, y * sy);
    g.stroke();
  }
  g.setLineDash([]);
  const m = road.matrix;
  const world = (x: number, y: number): [number, number] => {
    const w = m[6] * x + m[7] * y + m[8];
    return [
      ((m[0] * x + m[1] * y + m[2]) / w) * sx,
      ((m[3] * x + m[4] * y + m[5]) / w) * sy,
    ];
  };
  const now = view.at(view.frame);
  for (const [model, colour] of [
    [view.left, CYAN],
    [view.right, AMBER],
  ]) {
    for (const r of now?.m[model] ?? []) {
      const active =
        view.selected?.model === model && view.selected.track === r[0];
      const trail = path(
        view.at,
        model,
        r[0],
        view.frame - view.scene.fps * (active ? 6 : 1),
        view.frame,
      ).map(([x, y]) => world(x, y));
      line(g, trail, colour, (active ? 2.5 : 1.2) * view.dpr, active ? 1 : 0.5);
      const [x, y] = world(r[1] + r[3] / 2, r[2] + r[4]);
      g.fillStyle = colour;
      g.globalAlpha = model === view.left ? 0.75 : 1;
      g.beginPath();
      g.arc(x, y, (active ? 5 : 3) * view.dpr, 0, 7);
      g.fill();
      g.globalAlpha = 1;
    }
  }
}
