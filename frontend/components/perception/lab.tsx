"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  Keyboard,
  Link2,
  Maximize,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  X,
} from "lucide-react";
import {
  BASE,
  clock,
  loadIndex,
  loadScene,
  useFrames,
  type Failure,
  type Index,
  type Moment,
  type Scene,
} from "./data";
import { draw, hit, path, plan, type Layers, type Selected } from "./draw";
import { TopBar } from "./top-bar";
import css from "./lab.module.css";

const SPEEDS = [0.25, 0.5, 1, 2];
const KIND: Record<Moment["type"], string> = {
  missed: "Missed vehicle",
  false: "False detection",
  switch: "Identity switch",
  only: "Only this model sees it",
};
const LAYERS: [keyof Layers, string, string][] = [
  ["boxes", "Boxes", "1"],
  ["truth", "Labels", "2"],
  ["trails", "Trails", "3"],
  ["scores", "Confidence", "4"],
];
const initial = () =>
  typeof window === "undefined"
    ? new URLSearchParams()
    : new URLSearchParams(window.location.search);

export function PerceptionLab() {
  const [index, setIndex] = useState<Index | null>(null);
  const [scene, setScene] = useState<Scene | null>(null);
  const [failed, setFailed] = useState("");
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [divider, setDivider] = useState(0.5);
  const [layers, setLayers] = useState<Layers>({
    boxes: true,
    truth: true,
    trails: true,
    scores: false,
  });
  const [pair, setPair] = useState<[string, string]>(["pretrained", "trained"]);
  const [selected, setSelected] = useState<Selected>(null);
  const [hover, setHover] = useState<Selected>(null);
  const [tab, setTab] = useState<"moments" | "failures">("moments");
  const [kind, setKind] = useState<Moment["type"] | "all">("all");
  const [sheet, setSheet] = useState(false);
  const [notice, setNotice] = useState("");
  const [help, setHelp] = useState(false);
  const { at, want, version } = useFrames(scene);
  const video = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const above = useRef<HTMLCanvasElement>(null);
  const start = useRef<{ t: number; go: boolean }>({ t: 0, go: true });

  // First load: the address decides the scene, time, models and selected vehicle.
  useEffect(() => {
    const query = initial();
    loadIndex()
      .then(async (data) => {
        const wanted =
          data.scenes.find((s) => s.id === query.get("scene")) ??
          data.scenes[0];
        const loaded = await loadScene(wanted.id);
        const known = (id: string | null, or: string) =>
          data.models.some((m) => m.id === id) ? id! : or;
        setPair([
          known(query.get("a"), data.models[0].id),
          known(
            query.get("b"),
            data.models[Math.min(1, data.models.length - 1)].id,
          ),
        ]);
        const t = Number(query.get("t")) || 0;
        start.current = {
          t,
          go:
            !query.has("t") &&
            !matchMedia("(prefers-reduced-motion: reduce)").matches,
        };
        if (query.has("track") && query.has("model"))
          setSelected({
            model: query.get("model")!,
            track: Number(query.get("track")),
          });
        setIndex(data);
        setScene(loaded);
        setFrame(
          Math.min(loaded.frames - 1, Math.max(0, Math.round(t * loaded.fps))),
        );
      })
      .catch(() =>
        setFailed(
          "The recording could not be loaded. Check the connection and reload the page.",
        ),
      );
  }, []);

  const last = scene ? scene.frames - 1 : 0;
  const seek = useCallback(
    (number: number) => {
      if (!scene) return;
      const next = Math.max(0, Math.min(scene.frames - 1, Math.round(number)));
      setFrame(next);
      if (video.current) video.current.currentTime = (next + 0.5) / scene.fps;
    },
    [scene],
  );
  const stop = useCallback(() => {
    video.current?.pause();
    setPlaying(false);
  }, []);
  const move = (number: number) => {
    stop();
    seek(number);
  };
  const toggle = useCallback(() => setPlaying((v) => !v), []);

  async function open(id: string, then?: { t: number; pick?: Selected }) {
    stop();
    try {
      const next = id === scene?.id && scene ? scene : await loadScene(id);
      const t = then?.t ?? 0;
      start.current = { t, go: !then };
      setSelected(then?.pick ?? null);
      setScene(next);
      setFrame(Math.round(t * next.fps));
      if (next === scene && video.current)
        video.current.currentTime = t + 0.5 / next.fps;
      setKind("all");
    } catch {
      setNotice("That scene could not be loaded.");
    }
  }

  // Load what is on screen and what comes next.
  useEffect(() => {
    if (!scene) return;
    const chunk = Math.floor(frame / scene.chunk_frames);
    want(chunk);
    want(chunk + 1);
  }, [frame, scene, want]);

  // The clock. Footage drives the boxes, so they can never drift apart; label-only scenes keep their own time.
  useEffect(() => {
    if (!scene || !playing) return;
    const film = video.current;
    let request = 0;
    let alive = true;
    if (film) {
      film.playbackRate = speed;
      film.play().catch(() => alive && setPlaying(false));
      const step = (_: number, info?: { mediaTime: number }) => {
        if (!alive) return;
        setFrame(
          Math.min(
            scene.frames - 1,
            Math.floor(
              (info?.mediaTime ?? film.currentTime) * scene.fps + 0.01,
            ),
          ),
        );
        again();
      };
      const again = () => {
        request = film.requestVideoFrameCallback
          ? film.requestVideoFrameCallback(step)
          : requestAnimationFrame((n) => step(n));
      };
      again();
      return () => {
        alive = false;
        film.pause();
        if (film.cancelVideoFrameCallback)
          film.cancelVideoFrameCallback(request);
        else cancelAnimationFrame(request);
      };
    }
    let before = performance.now();
    let rest = 0;
    const step = (time: number) => {
      rest += ((time - before) / 1000) * scene.fps * speed;
      before = time;
      const whole = Math.floor(rest);
      rest -= whole;
      if (whole) setFrame((n) => (n + whole >= scene.frames ? 0 : n + whole));
      request = requestAnimationFrame(step);
    };
    request = requestAnimationFrame(step);
    return () => cancelAnimationFrame(request);
  }, [playing, scene, speed]);

  // Paint.
  const [size, setSize] = useState(0);
  useEffect(() => {
    if (!stage.current) return;
    const watch = new ResizeObserver(() => setSize((n) => n + 1));
    watch.observe(stage.current);
    return () => watch.disconnect();
  }, [scene]);
  useEffect(() => {
    if (!scene) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const view = {
      scene,
      frame,
      at,
      left: pair[0],
      right: pair[1],
      divider,
      layers,
      selected,
      hover,
      dpr,
    };
    for (const [canvas, paint] of [
      [overlay.current, draw],
      [above.current, plan],
    ] as const) {
      if (!canvas) continue;
      const wide = Math.round(canvas.clientWidth * dpr);
      const high = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== wide || canvas.height !== high) {
        canvas.width = wide;
        canvas.height = high;
      }
      paint(canvas, view);
    }
  }, [scene, frame, at, version, pair, divider, layers, selected, hover, size]);

  const moments = useMemo(
    () =>
      (scene?.events ?? [])
        .filter(
          (e) => pair.includes(e.model) && (kind === "all" || e.type === kind),
        )
        .sort((a, b) => a.frame + a.end - b.frame - b.end),
    [scene, pair, kind],
  );
  const name = (id: string) =>
    index?.models.find((m) => m.id === id)?.name ?? id;

  const jump = useCallback(
    (moment: Moment) => {
      stop();
      seek(Math.round((moment.frame + moment.end) / 2));
      setSelected(
        moment.track != null
          ? { model: moment.model, track: moment.track }
          : null,
      );
      // Move the divider so that the model in question covers the vehicle.
      if (scene) {
        const middle = (moment.box[0] + moment.box[2] / 2) / scene.width;
        setDivider((d) =>
          moment.model === pair[0]
            ? Math.max(d, Math.min(0.98, middle + 0.12))
            : Math.min(d, Math.max(0.02, middle - 0.12)),
        );
      }
    },
    [pair, scene, seek, stop],
  );
  const step = useCallback(
    (direction: 1 | -1) => {
      const list = direction > 0 ? moments : [...moments].reverse();
      const next = list.find((e) => {
        const middle = Math.round((e.frame + e.end) / 2);
        return direction > 0 ? middle > frame : middle < frame;
      });
      if (next) jump(next);
    },
    [frame, jump, moments],
  );

  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)
      )
        return;
      if (
        target.tagName === "BUTTON" &&
        (event.key === " " || event.key === "Enter")
      )
        return;
      const jumpBy = event.shiftKey ? (scene?.fps ?? 1) : 1;
      const layer = LAYERS.find(([, , key]) => key === event.key);
      if (event.key === " ") toggle();
      else if (event.key === "ArrowRight") move(frame + jumpBy);
      else if (event.key === "ArrowLeft") move(frame - jumpBy);
      else if (event.key === "]") step(1);
      else if (event.key === "[") step(-1);
      else if (event.key === "f") fullscreen();
      else if (event.key === "Escape") {
        setSelected(null);
        setHelp(false);
      } else if (layer) setLayers((v) => ({ ...v, [layer[0]]: !v[layer[0]] }));
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  });

  function fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else
      root.current
        ?.requestFullscreen?.()
        .catch(() => setNotice("Full screen is not available here."));
  }
  function locate(event: React.PointerEvent | React.MouseEvent) {
    if (!scene || !stage.current) return null;
    const area = stage.current.getBoundingClientRect();
    const x = (event.clientX - area.left) / area.width;
    const model = x < divider ? pair[0] : pair[1];
    const row = hit(
      at(frame)?.m[model],
      x * scene.width,
      ((event.clientY - area.top) / area.height) * scene.height,
    );
    return row ? { model, track: row[0] } : null;
  }
  function drag(event: React.PointerEvent) {
    event.preventDefault();
    const area = stage.current!.getBoundingClientRect();
    const move = (e: PointerEvent) =>
      setDivider(
        Math.max(0.02, Math.min(0.98, (e.clientX - area.left) / area.width)),
      );
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  }
  async function share() {
    if (!scene) return;
    const query = new URLSearchParams({
      scene: scene.id,
      t: (frame / scene.fps).toFixed(2),
      a: pair[0],
      b: pair[1],
    });
    if (selected) {
      query.set("model", selected.model);
      query.set("track", String(selected.track));
    }
    const link = `${window.location.origin}/perception?${query}`;
    window.history.replaceState(null, "", `?${query}`);
    try {
      await navigator.clipboard.writeText(link);
      setNotice("Link copied");
    } catch {
      setNotice("The link is in the address bar");
    }
  }
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 2200);
    return () => clearTimeout(timer);
  }, [notice]);

  if (failed)
    return (
      <div className={css.lab}>
        <TopBar />
        <p className={css.fatal} role="alert">
          {failed}
        </p>
      </div>
    );

  return (
    <div className={css.lab} ref={root}>
      <TopBar />
      <h1 className={css.unseen}>Compare traffic detectors on real footage</h1>
      <div className={css.bar}>
        <div className={css.scenes} role="group" aria-label="Scene">
          {(index?.scenes ?? []).map((s) => (
            <button
              key={s.id}
              aria-pressed={s.id === scene?.id}
              onClick={() => open(s.id)}
            >
              {s.title}
            </button>
          ))}
        </div>
        <div className={css.layers} role="group" aria-label="Show">
          {LAYERS.filter(([key]) => key !== "truth" || scene?.ground_truth).map(
            ([key, label]) => (
              <button
                key={key}
                aria-pressed={layers[key]}
                onClick={() => setLayers((v) => ({ ...v, [key]: !v[key] }))}
              >
                {label}
              </button>
            ),
          )}
        </div>
      </div>

      <main className={css.work}>
        <section className={css.view} aria-label="Recording">
          <div
            ref={stage}
            className={css.stage}
            style={{
              aspectRatio: scene ? `${scene.width}/${scene.height}` : "16/9",
            }}
            onPointerMove={(e) => {
              if (e.pointerType !== "mouse") return;
              const next = locate(e);
              if (next?.track !== hover?.track || next?.model !== hover?.model)
                setHover(next);
            }}
            onPointerLeave={() => setHover(null)}
            onClick={(e) => {
              const next = locate(e);
              setSelected(next);
              if (next) stop();
              if (next) setSheet(true);
            }}
          >
            {scene?.video ? (
              <video
                key={scene.id}
                ref={video}
                src={`${BASE}${scene.id}/${scene.video}`}
                poster={`${BASE}${scene.id}/poster.jpg`}
                muted
                playsInline
                loop
                preload="auto"
                aria-label={`Traffic footage: ${scene.place}`}
                onLoadedMetadata={(e) => {
                  e.currentTarget.currentTime =
                    start.current.t + 0.5 / scene.fps;
                  if (start.current.go) setPlaying(true);
                }}
              />
            ) : null}
            <canvas
              ref={overlay}
              aria-hidden="true"
              className={hover ? css.pick : undefined}
            />
            {scene && !at(frame) ? (
              <span className={css.wait}>Loading detections</span>
            ) : null}
            <ModelTag
              side="left"
              value={pair[0]}
              index={index}
              count={at(frame)?.m[pair[0]]?.length}
              change={(id) => setPair([id, pair[1]])}
            />
            <ModelTag
              side="right"
              value={pair[1]}
              index={index}
              count={at(frame)?.m[pair[1]]?.length}
              change={(id) => setPair([pair[0], id])}
            />
            <div className={css.divider} style={{ left: `${divider * 100}%` }}>
              <button
                role="slider"
                aria-label="Comparison divider"
                aria-valuemin={2}
                aria-valuemax={98}
                aria-valuenow={Math.round(divider * 100)}
                onPointerDown={drag}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  const by =
                    e.key === "ArrowLeft"
                      ? -0.02
                      : e.key === "ArrowRight"
                        ? 0.02
                        : 0;
                  if (!by) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setDivider((d) => Math.max(0.02, Math.min(0.98, d + by)));
                }}
              >
                <ChevronLeft size={13} />
                <ChevronRight size={13} />
              </button>
            </div>
          </div>

          <div className={css.transport}>
            <button onClick={() => move(frame - 1)} aria-label="Previous frame">
              <ChevronLeft size={17} />
            </button>
            <button
              className={css.play}
              onClick={toggle}
              aria-label={playing ? "Pause" : "Play"}
            >
              {playing ? <Pause size={17} /> : <Play size={17} />}
            </button>
            <button onClick={() => move(frame + 1)} aria-label="Next frame">
              <ChevronRight size={17} />
            </button>
            <output className={css.time}>
              {clock(scene ? frame / scene.fps : 0)}
              <span> / {clock(scene ? scene.frames / scene.fps : 0)}</span>
            </output>
            <label className={css.speed}>
              <span className="sr-only">Speed</span>
              <select
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value))}
              >
                {SPEEDS.map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
            </label>
            <span className={css.push} />
            <button
              onClick={() => step(-1)}
              aria-label="Previous moment"
              title="Previous moment  ["
            >
              <SkipBack size={16} />
            </button>
            <button
              onClick={() => step(1)}
              aria-label="Next moment"
              title="Next moment  ]"
            >
              <SkipForward size={16} />
            </button>
            <button
              onClick={share}
              aria-label="Copy a link to this moment"
              title="Copy link"
            >
              <Link2 size={16} />
            </button>
            <button
              onClick={() => setHelp((v) => !v)}
              aria-label="Keyboard shortcuts"
              aria-expanded={help}
              className={css.wide}
            >
              <Keyboard size={16} />
            </button>
            <button
              onClick={fullscreen}
              aria-label="Full screen"
              title="Full screen  F"
            >
              <Maximize size={16} />
            </button>
          </div>
          <Timeline
            scene={scene}
            moments={moments}
            pair={pair}
            frame={frame}
            last={last}
            seek={move}
          />
          {help ? (
            <p className={css.help}>
              <kbd>Space</kbd> play <kbd>←</kbd>
              <kbd>→</kbd> one frame <kbd>Shift</kbd> one second <kbd>[</kbd>
              <kbd>]</kbd> moments <kbd>1</kbd>–<kbd>4</kbd> layers <kbd>F</kbd>{" "}
              full screen
            </p>
          ) : null}
          <p className={css.credit}>
            {scene?.credit ? (
              <>
                {scene.place}. Footage:{" "}
                <a href={scene.credit.url}>{scene.credit.by}</a>,{" "}
                {scene.credit.license}, resized. It has no labels, so a
                difference between the models is not proof of which one is
                right.
              </>
            ) : scene ? (
              <>
                {scene.place}. The dataset&rsquo;s footage is not shared here.
                White boxes are its human labels; dashed boxes match no label.
              </>
            ) : null}
          </p>
        </section>

        <aside className={css.side} data-open={sheet} aria-label="Inspector">
          <button
            className={css.handle}
            onClick={() => setSheet((v) => !v)}
            aria-expanded={sheet}
          >
            {selected ? `Vehicle ${selected.track}` : "Inspect"}
          </button>
          {scene?.plan ? (
            <figure className={css.plan}>
              <canvas
                ref={above}
                aria-label="Bird's-eye view of both models' tracks"
                role="img"
              />
              <figcaption>
                Bird&rsquo;s-eye view, estimated from lane markings
              </figcaption>
            </figure>
          ) : null}
          {selected && scene ? (
            <Vehicle
              scene={scene}
              at={at}
              frame={frame}
              selected={selected}
              pair={pair}
              name={name}
              close={() => setSelected(null)}
              seek={move}
            />
          ) : (
            <p className={css.hint}>
              Select a vehicle in the picture to follow it.
            </p>
          )}
          <div className={css.tabs} role="tablist" aria-label="Lists">
            <button
              role="tab"
              id="tab-moments"
              aria-controls="list"
              aria-selected={tab === "moments"}
              onClick={() => setTab("moments")}
            >
              Moments
            </button>
            <button
              role="tab"
              id="tab-failures"
              aria-controls="list"
              aria-selected={tab === "failures"}
              onClick={() => setTab("failures")}
            >
              Failures explained
            </button>
          </div>
          <div
            id="list"
            role="tabpanel"
            aria-labelledby={`tab-${tab}`}
            className={css.list}
            tabIndex={0}
          >
            {tab === "moments" ? (
              <>
                <label className={css.filter}>
                  <span className="sr-only">Kind of moment</span>
                  <select
                    value={kind}
                    onChange={(e) => setKind(e.target.value as typeof kind)}
                  >
                    <option value="all">
                      All{" "}
                      {scene?.events.filter((e) => pair.includes(e.model))
                        .length ?? 0}{" "}
                      moments
                    </option>
                    {(Object.keys(KIND) as Moment["type"][])
                      .filter((k) => scene?.events.some((e) => e.type === k))
                      .map((k) => (
                        <option key={k} value={k}>
                          {KIND[k]}
                        </option>
                      ))}
                  </select>
                </label>
                <ol>
                  {moments.map((e, i) => (
                    <li key={i}>
                      <button
                        onClick={() => jump(e)}
                        data-model={e.model === pair[0] ? "a" : "b"}
                        aria-current={
                          frame >= e.frame && frame <= e.end
                            ? "true"
                            : undefined
                        }
                      >
                        <time>
                          {clock(
                            scene ? (e.frame + e.end) / 2 / scene.fps : 0,
                          ).slice(0, -1)}
                        </time>
                        <span>{KIND[e.type]}</span>
                        <em>{name(e.model)}</em>
                      </button>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <Failures
                index={index}
                open={(f) => {
                  if (f.model !== pair[0] && f.model !== pair[1])
                    setPair([pair[0], f.model]);
                  setDivider(f.model === pair[0] ? 0.98 : 0.02);
                  void open(f.scene, {
                    t: f.t,
                    pick:
                      f.track != null
                        ? { model: f.model, track: f.track }
                        : null,
                  });
                }}
              />
            )}
          </div>
        </aside>
      </main>
      <p className={css.toast} role="status" data-show={Boolean(notice)}>
        {notice}
      </p>
    </div>
  );
}

function ModelTag({
  side,
  value,
  index,
  count,
  change,
}: {
  side: "left" | "right";
  value: string;
  index: Index | null;
  count?: number;
  change: (id: string) => void;
}) {
  return (
    <label
      className={css.model}
      data-side={side}
      onClick={(e) => e.stopPropagation()}
    >
      <span className="sr-only">Model on the {side}</span>
      <select value={value} onChange={(e) => change(e.target.value)}>
        {(index?.models ?? []).map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <b>{count ?? "–"}</b>
    </label>
  );
}

const SLOTS = 160;
function Timeline({
  scene,
  moments,
  pair,
  frame,
  last,
  seek,
}: {
  scene: Scene | null;
  moments: Moment[];
  pair: [string, string];
  frame: number;
  last: number;
  seek: (n: number) => void;
}) {
  const total = Math.max(1, last);
  const bars = useMemo(() => {
    const count = pair.map(() => new Array<number>(SLOTS).fill(0));
    for (const m of moments) {
      const row = pair.indexOf(m.model);
      const from = Math.floor((m.frame / total) * SLOTS);
      const to = Math.min(SLOTS - 1, Math.floor((m.end / total) * SLOTS));
      for (let i = from; i <= to; i++) count[row][i]++;
    }
    return { count, most: Math.max(3, ...count.flat()) };
  }, [moments, pair, total]);
  return (
    <div className={css.timeline}>
      <input
        type="range"
        min={0}
        max={last}
        value={frame}
        onChange={(e) => seek(Number(e.target.value))}
        aria-label="Position in the recording"
        aria-valuetext={scene ? clock(frame / scene.fps) : undefined}
      />
      <svg
        viewBox={`0 0 ${SLOTS} 40`}
        preserveAspectRatio="none"
        role="img"
        aria-label="How many moments each model has at each time"
        onClick={(e) => {
          const area = e.currentTarget.getBoundingClientRect();
          seek(((e.clientX - area.left) / area.width) * total);
        }}
      >
        {bars.count.map((row, side) =>
          row.map((n, i) => {
            const height = (n / bars.most) * 19;
            return n ? (
              <rect
                key={`${side}${i}`}
                className={side ? css.b : css.a}
                x={i + 0.1}
                width={0.8}
                y={side ? 20.5 : 19.5 - height}
                height={height}
              />
            ) : null;
          }),
        )}
        <line
          x1={(frame / total) * SLOTS}
          x2={(frame / total) * SLOTS}
          y1={0}
          y2={40}
        />
      </svg>
    </div>
  );
}

function Vehicle({
  scene,
  at,
  frame,
  selected,
  pair,
  name,
  close,
  seek,
}: {
  scene: Scene;
  at: ReturnType<typeof useFrames>["at"];
  frame: number;
  selected: NonNullable<Selected>;
  pair: [string, string];
  name: (id: string) => string;
  close: () => void;
  seek: (n: number) => void;
}) {
  const history: { n: number; score: number }[] = [];
  for (let n = 0; n < scene.frames; n++) {
    const row = at(n)?.m[selected.model]?.find((r) => r[0] === selected.track);
    if (row) history.push({ n, score: row[5] });
  }
  const now = at(frame)?.m[selected.model]?.find(
    (r) => r[0] === selected.track,
  );
  const otherModel = pair.find((id) => id !== selected.model);
  const other =
    now && otherModel ? near(at(frame)?.m[otherModel] ?? [], now) : null;
  const label = now ? near(at(frame)?.g ?? [], now) : null;
  const steps = path(
    at,
    selected.model,
    selected.track,
    frame - scene.fps,
    frame,
  );
  const moved =
    steps.length > 1
      ? Math.hypot(
          steps.at(-1)![0] - steps[0][0],
          steps.at(-1)![1] - steps[0][1],
        )
      : 0;
  const first = history[0]?.n ?? 0;
  const final = history.at(-1)?.n ?? 0;
  return (
    <section
      className={css.vehicle}
      data-model={selected.model === pair[0] ? "a" : "b"}
      aria-label="Selected vehicle"
    >
      <header>
        <h2>Vehicle {selected.track}</h2>
        <span>{name(selected.model)}</span>
        <button onClick={close} aria-label="Clear selection">
          <X size={15} />
        </button>
      </header>
      <dl>
        <div>
          <dt>Confidence</dt>
          <dd>{now ? `${now[5]}%` : "Not visible"}</dd>
        </div>
        <div>
          <dt>{otherModel ? name(otherModel) : "Other model"}</dt>
          <dd>
            {!now ? "–" : other ? `Agrees, ${other[5]}%` : "Does not see it"}
          </dd>
        </div>
        {scene.ground_truth ? (
          <div>
            <dt>Human label</dt>
            <dd>
              {!now
                ? "–"
                : label
                  ? `Matches${label[5] ? `, ${label[5]}% hidden` : ""}`
                  : "None here"}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Movement, last second</dt>
          <dd>{now ? `${Math.round(moved)} px` : "–"}</dd>
        </div>
        <div>
          <dt>Tracked for</dt>
          <dd>{((final - first) / scene.fps).toFixed(1)} s</dd>
        </div>
      </dl>
      {history.length > 1 ? (
        <svg
          viewBox="0 0 300 46"
          role="img"
          aria-label={`Confidence over time, from ${Math.min(...history.map((h) => h.score))}% to ${Math.max(...history.map((h) => h.score))}%`}
          onClick={(e) => {
            const area = e.currentTarget.getBoundingClientRect();
            seek(
              first + ((e.clientX - area.left) / area.width) * (final - first),
            );
          }}
        >
          <path
            d={history
              .map(
                (h, i) =>
                  `${i ? "L" : "M"}${((h.n - first) / Math.max(1, final - first)) * 300},${44 - h.score * 0.42}`,
              )
              .join("")}
          />
          {frame >= first && frame <= final ? (
            <line
              x1={((frame - first) / Math.max(1, final - first)) * 300}
              x2={((frame - first) / Math.max(1, final - first)) * 300}
              y1={0}
              y2={46}
            />
          ) : null}
        </svg>
      ) : null}
    </section>
  );
}

/** The row that overlaps a box by at least 30%, if there is one. */
function near<T extends number[]>(
  rows: T[],
  [, x, y, w, h]: number[],
): T | null {
  let best: T | null = null;
  let most = 0.3;
  for (const r of rows) {
    const wide = Math.min(x + w, r[1] + r[3]) - Math.max(x, r[1]);
    const high = Math.min(y + h, r[2] + r[4]) - Math.max(y, r[2]);
    if (wide <= 0 || high <= 0) continue;
    const share = (wide * high) / (w * h + r[3] * r[4] - wide * high);
    if (share >= most) [best, most] = [r, share];
  }
  return best;
}

function Failures({
  index,
  open,
}: {
  index: Index | null;
  open: (f: Failure) => void;
}) {
  return (
    <ul className={css.failures}>
      {(index?.failures ?? []).map((f) => {
        const scene = index?.scenes.find((s) => s.id === f.scene);
        return (
          <li key={f.title}>
            <h3>{f.title}</h3>
            <p>{f.text}</p>
            <p className={css.proof}>
              {scene?.ground_truth
                ? "Checked against human labels"
                : "No labels; judged by eye"}
            </p>
            <button onClick={() => open(f)}>Show it</button>
            <Link href={f.experiment}>Experiment</Link>
          </li>
        );
      })}
    </ul>
  );
}
