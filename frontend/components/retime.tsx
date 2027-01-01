"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Printer, Upload } from "lucide-react";
import { Shell } from "./shell";
import styles from "./retime.module.css";
import {
  dayTotals,
  daySchedule,
  emptyFlow,
  evaluate,
  limits,
  lostTime,
  planAt,
  problems,
  SIDES,
  textbookDay,
  type Interval,
  type Lanes,
  type Period,
  type Plan,
  type Side,
  type Site,
} from "@/lib/retime/engine";
import {
  intervals,
  readCsv,
  writeCsv,
  type CountRow,
} from "@/lib/retime/counts";

type Entry = [
  px: number,
  name: string,
  counted: string,
  hoursSaved: number | null,
];
type Stored = {
  lanes: Record<Side, Lanes>;
  mapped: boolean;
  speedKmh: { ns: number; ew: number };
  rows: CountRow[];
};
type Junction = {
  name: string;
  source: string;
  mapped: boolean;
  lanes: Record<Side, Lanes>;
  speedKmh: { ns: number; ew: number };
  day: Interval[];
};
const FIRST = 119;
const SIDE_NAMES: Record<Side, string> = {
  n: "From the north",
  e: "From the east",
  s: "From the south",
  w: "From the west",
};
const LANE_NAMES = {
  left: "Left only",
  through: "Through",
  right: "Right only",
} as const;
const LANE_KEYS = ["left", "through", "right"] as const;

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const whole = (value: number) => Math.round(value).toLocaleString("en-CA");

function save(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** A number box that lets people clear it while typing. */
function NumberBox({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      type="number"
      aria-label={label}
      min={min}
      max={max}
      value={text ?? value}
      onChange={(event) => {
        setText(event.target.value);
        const next = Number(event.target.value);
        if (event.target.value && next >= min && next <= max)
          onChange(Math.round(next));
      }}
      onBlur={() => setText(null)}
    />
  );
}

export function Retime() {
  const [index, setIndex] = useState<Entry[]>([]);
  const [junction, setJunction] = useState<Junction | null>(null);
  const [query, setQuery] = useState("");
  const [fault, setFault] = useState("");
  const [cycle, setCycle] = useState(0);
  const [arrows, setArrows] = useState({ ns: true, ew: true });
  const [current, setCurrent] = useState<Plan | null>(null);
  const latest = useRef(0);

  async function open(px: number, list: Entry[]) {
    const request = ++latest.current;
    try {
      const response = await fetch(`/retime/counts/${px % 40}.json`);
      if (!response.ok) throw new Error();
      const found = ((await response.json()) as Record<string, Stored>)[px];
      const entry = list.find((e) => e[0] === px);
      if (!found || !entry) throw new Error();
      if (request !== latest.current) return;
      setJunction({
        name: entry[1],
        source: `Toronto count of ${entry[2]}`,
        mapped: found.mapped,
        lanes: found.lanes,
        speedKmh: found.speedKmh,
        day: intervals(found.rows),
      });
      setCurrent(null);
      setCycle(0);
      setQuery("");
      setFault("");
    } catch {
      if (request === latest.current)
        setFault(
          "That count didn't load. Check your connection and try again.",
        );
    }
  }
  useEffect(() => {
    fetch("/retime/index.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((list: Entry[]) => {
        setIndex(list);
        const asked = Number(
          new URLSearchParams(window.location.search).get("signal"),
        );
        return open(list.some((e) => e[0] === asked) ? asked : FIRST, list);
      })
      .catch(() =>
        setFault(
          "The list of Toronto signals didn't load. You can still upload a count.",
        ),
      );
  }, []);

  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return index
      .filter((e) => words.every((w) => e[1].toLowerCase().includes(w)))
      .slice(0, 8);
  }, [index, query]);
  const ranked = useMemo(
    () =>
      index
        .filter((e) => e[3] !== null)
        .sort((a, b) => b[3]! - a[3]!)
        .slice(0, 10),
    [index],
  );

  async function upload(file: File) {
    try {
      const day = readCsv(await file.text());
      latest.current++;
      setJunction((before) => ({
        name: file.name.replace(/\.csv$/i, ""),
        source: "Your count",
        mapped: true,
        lanes: before?.lanes ?? {
          n: { left: 1, through: 2, right: 0 },
          e: { left: 1, through: 2, right: 0 },
          s: { left: 1, through: 2, right: 0 },
          w: { left: 1, through: 2, right: 0 },
        },
        speedKmh: before?.speedKmh ?? { ns: 50, ew: 50 },
        day,
      }));
      setCurrent(null);
      setFault("");
    } catch (error) {
      setFault(
        error instanceof Error ? error.message : "That file couldn't be read.",
      );
    }
  }

  const site = useMemo<Site | null>(
    () =>
      junction && {
        lanes: junction.lanes,
        speedKmh: junction.speedKmh,
        arrows,
        ...(cycle ? { cycle } : {}),
      },
    [junction, arrows, cycle],
  );
  const result = useMemo(() => {
    if (!junction || !site) return null;
    try {
      const schedule = daySchedule(junction.day, site);
      const before: Period[] = current
        ? [{ start: 0, end: 1440, plan: current }]
        : textbookDay(junction.day, site);
      return {
        schedule,
        before,
        was: dayTotals(before, junction.day, site),
        now: dayTotals(schedule, junction.day, site),
        limits: limits(site),
      };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : "No plan fits.",
      };
    }
  }, [junction, site, current]);

  function timingSheet() {
    if (!result || "error" in result || !junction) return;
    const l = result.limits;
    save(
      "signal-timings.csv",
      [
        "from,to,cycle,north_south_arrow,north_south_green,north_south_yellow,north_south_all_red,east_west_arrow,east_west_green,east_west_yellow,east_west_all_red,walk,north_south_flashing_hand,east_west_flashing_hand",
        ...result.schedule.map(({ start, end, plan: p }) =>
          [
            clock(start),
            clock(end),
            p.cycle,
            p.nsLeft,
            p.ns,
            l.ns.yellow,
            l.ns.allRed,
            p.ewLeft,
            p.ew,
            l.ew.yellow,
            l.ew.allRed,
            l.walk,
            l.flashNs,
            l.flashEw,
          ].join(","),
        ),
      ].join("\n"),
    );
  }

  const good = result && !("error" in result) ? result : null;
  const saved = good
    ? good.was.vehicleHours +
      good.was.pedHours -
      good.now.vehicleHours -
      good.now.pedHours
    : 0;
  const faults = current && site ? problems(current, site) : [];
  const compared = current ? "Your current timing" : "Textbook plan";

  return (
    <Shell eyebrow="SIGNAL RETIMING" title="Retime a traffic signal">
      <div className={styles.page}>
        <p className={styles.lead}>
          Pick a Toronto signal or bring your own traffic count. ATLAS works out
          the timings for each part of the day and keeps enough green for people
          to cross.
        </p>
        <div className={styles.pick}>
          <div className={styles.search}>
            <label htmlFor="signal-search">Find a Toronto signal</label>
            <input
              id="signal-search"
              type="search"
              placeholder="Street names, such as Bathurst Finch"
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <ul className={styles.matches}>
                {matches.map((e) => (
                  <li key={e[0]}>
                    <button
                      type="button"
                      onClick={() => void open(e[0], index)}
                    >
                      {e[1]}
                    </button>
                  </li>
                ))}
                {!matches.length && <li>No counted signal matches that.</li>}
              </ul>
            )}
          </div>
          <label className={`button secondary ${styles.upload}`}>
            <Upload size={15} /> Upload a count
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
                event.target.value = "";
              }}
            />
          </label>
          <button
            type="button"
            className="text-button"
            disabled={!junction}
            onClick={() =>
              junction && save("traffic-count.csv", writeCsv(junction.day))
            }
          >
            <Download size={15} /> Download this count as a template
          </button>
        </div>
        {fault && (
          <p role="alert" className={styles.fault}>
            {fault}
          </p>
        )}
        {!junction && !fault && <p>Loading the first signal…</p>}
        {junction && (
          <>
            <section className={styles.title}>
              <h2>{junction.name}</h2>
              <p>
                {junction.source}
                {good &&
                  `, ${whole(good.now.vehicles)} vehicles and ${whole(good.now.peds)} people crossing`}
              </p>
            </section>
            {result && "error" in result && (
              <p role="alert" className={styles.fault}>
                {result.error}
              </p>
            )}
            {good && (
              <>
                <dl className={styles.figures}>
                  <div>
                    <dt>Average wait per vehicle</dt>
                    <dd>{good.now.vehicleDelay.toFixed(0)} s</dd>
                    <dd className={styles.note}>
                      {compared}: {good.was.vehicleDelay.toFixed(0)} s
                    </dd>
                  </div>
                  <div>
                    <dt>Average wait to cross on foot</dt>
                    <dd>{good.now.pedDelay.toFixed(0)} s</dd>
                    <dd className={styles.note}>
                      {compared}: {good.was.pedDelay.toFixed(0)} s
                    </dd>
                  </div>
                  <div>
                    <dt>
                      {saved >= 0 ? "Waiting avoided" : "Waiting added"} over
                      the count
                    </dt>
                    <dd>{whole(Math.abs(saved))} hours</dd>
                    <dd className={styles.note}>
                      Drivers and pedestrians together
                    </dd>
                  </div>
                </dl>
                <DelayChart
                  junction={junction}
                  site={site!}
                  before={good.before}
                  after={good.schedule}
                  compared={compared}
                />
                <section>
                  <div className={styles.head}>
                    <h3>Timings to use</h3>
                    <div className="button-row">
                      <button
                        type="button"
                        className="button secondary"
                        onClick={timingSheet}
                      >
                        <Download size={15} /> Save as CSV
                      </button>
                      <button
                        type="button"
                        className="button secondary"
                        onClick={() => window.print()}
                      >
                        <Printer size={15} /> Print
                      </button>
                    </div>
                  </div>
                  <Timings periods={good.schedule} site={site!} />
                  <p>
                    Yellow is {good.limits.ns.yellow} s north–south and{" "}
                    {good.limits.ew.yellow} s east–west. All-red is{" "}
                    {good.limits.ns.allRed} s and {good.limits.ew.allRed} s.
                    Walk is at least {good.limits.walk} s, followed by a
                    flashing hand of {good.limits.flashNs} s north–south and{" "}
                    {good.limits.flashEw} s east–west. Nobody was counted
                    outside these hours, so keep your existing plan then.
                  </p>
                </section>
              </>
            )}
            <section className={styles.settings}>
              <h3>Check the junction</h3>
              {!junction.mapped && (
                <p className={styles.fault}>
                  The turn lanes here are an estimate because the map doesn’t
                  record them. Correct them before using these timings.
                </p>
              )}
              <div className={styles.columns}>
                <div
                  className={styles.scroll}
                  tabIndex={0}
                  role="region"
                  aria-label="Table, scrolls sideways"
                >
                  <table>
                    <caption>Lanes at the stop line</caption>
                    <thead>
                      <tr>
                        <th scope="col">Traffic</th>
                        {LANE_KEYS.map((k) => (
                          <th scope="col" key={k}>
                            {LANE_NAMES[k]}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {SIDES.map((side) => (
                        <tr key={side}>
                          <th scope="row">{SIDE_NAMES[side]}</th>
                          {LANE_KEYS.map((k) => (
                            <td key={k}>
                              <NumberBox
                                label={`${SIDE_NAMES[side]}, ${LANE_NAMES[k]} lanes`}
                                min={k === "through" ? 1 : 0}
                                max={k === "through" ? 5 : 3}
                                value={junction.lanes[side][k]}
                                onChange={(value) =>
                                  setJunction({
                                    ...junction,
                                    lanes: {
                                      ...junction.lanes,
                                      [side]: {
                                        ...junction.lanes[side],
                                        [k]: value,
                                      },
                                    },
                                  })
                                }
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className={styles.fields}>
                  {(["ns", "ew"] as const).map((street) => (
                    <label key={street}>
                      <span>
                        Speed limit{" "}
                        {street === "ns" ? "north–south" : "east–west"}, km/h
                      </span>
                      <NumberBox
                        label={`Speed limit ${street === "ns" ? "north–south" : "east–west"}`}
                        min={20}
                        max={100}
                        value={junction.speedKmh[street]}
                        onChange={(value) =>
                          setJunction({
                            ...junction,
                            speedKmh: { ...junction.speedKmh, [street]: value },
                          })
                        }
                      />
                    </label>
                  ))}
                  {(["ns", "ew"] as const).map((street) => (
                    <label key={street} className={styles.tick}>
                      <input
                        type="checkbox"
                        checked={arrows[street]}
                        onChange={(event) =>
                          setArrows({
                            ...arrows,
                            [street]: event.target.checked,
                          })
                        }
                      />
                      <span>
                        The {street === "ns" ? "north–south" : "east–west"}{" "}
                        signals can show a left arrow
                      </span>
                    </label>
                  ))}
                  <label className={styles.tick}>
                    <input
                      type="checkbox"
                      checked={cycle > 0}
                      onChange={(event) =>
                        setCycle(event.target.checked ? 90 : 0)
                      }
                    />
                    <span>
                      Keep one cycle length, to stay in step with nearby signals
                    </span>
                  </label>
                  {cycle > 0 && (
                    <label>
                      <span>Cycle length, seconds</span>
                      <NumberBox
                        label="Cycle length"
                        min={40}
                        max={180}
                        value={cycle}
                        onChange={setCycle}
                      />
                    </label>
                  )}
                </div>
              </div>
            </section>
            <section className={styles.settings}>
              <h3>Compare with the timing you have now</h3>
              <p>
                Toronto doesn’t publish its current timings, so the comparison
                above is a textbook plan worked out from the same count. Enter
                the real one for a real before and after.
              </p>
              {current ? (
                <>
                  <div className={styles.fields}>
                    {(
                      [
                        ["nsLeft", "North–south left arrow"],
                        ["ns", "North–south green"],
                        ["ewLeft", "East–west left arrow"],
                        ["ew", "East–west green"],
                      ] as const
                    ).map(([key, name]) => (
                      <label key={key}>
                        <span>{name}, seconds</span>
                        <NumberBox
                          label={name}
                          min={key.endsWith("Left") ? 0 : 5}
                          max={150}
                          value={current[key]}
                          onChange={(value) => {
                            const next = { ...current, [key]: value };
                            const total =
                              next.ns +
                              next.ew +
                              next.nsLeft +
                              next.ewLeft +
                              lostTime(next, limits(site!));
                            setCurrent({
                              ...next,
                              cycle: Math.round(total * 10) / 10,
                            });
                          }}
                        />
                      </label>
                    ))}
                  </div>
                  <p>
                    That makes a {current.cycle.toFixed(0)} s cycle with the
                    clearances above.
                  </p>
                  {faults.map((f) => (
                    <p key={f} className={styles.fault}>
                      {f}
                    </p>
                  ))}
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setCurrent(null)}
                  >
                    Go back to the textbook plan
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="button secondary"
                  disabled={!good}
                  onClick={() =>
                    good && setCurrent({ ...planAt(good.before, 480) })
                  }
                >
                  Enter current timing
                </button>
              )}
            </section>
          </>
        )}
        {ranked.length > 0 && (
          <section>
            <h3>Where new timings would help most in Toronto</h3>
            <p>
              Each signal was planned from an older count and scored on its
              newest one. Hours are waiting avoided on a counted day compared
              with the textbook plan. Signals with more traffic than they can
              carry are left out, because these formulas overstate the gain
              there.
            </p>
            <ol className={styles.ranking}>
              {ranked.map((e) => (
                <li key={e[0]}>
                  <button
                    type="button"
                    onClick={() => {
                      void open(e[0], index);
                      window.scrollTo({ top: 0 });
                    }}
                  >
                    {e[1]}
                  </button>
                  <span>{whole(e[3]!)} hours</span>
                </li>
              ))}
            </ol>
          </section>
        )}
        <section className={styles.limits}>
          <h3>Before you use a plan on the street</h3>
          <p>
            A licensed traffic engineer has to check it. The waits are
            calculated, not measured at the junction. Each signal is planned on
            its own, so keep its cycle length if it is timed with its
            neighbours. Buses, streetcars, cyclists and emergency vehicles get
            no special treatment.
          </p>
          <p>
            Contains information licensed under the{" "}
            <a href="https://open.toronto.ca/open-data-licence/">
              Open Government Licence – Toronto
            </a>
            . Lanes and speed limits ©{" "}
            <a href="https://www.openstreetmap.org/copyright">
              OpenStreetMap contributors
            </a>
            .{" "}
            <a href="https://github.com/youssef061204/ATLAS/blob/main/docs/retiming.md">
              How it works and how it was tested
            </a>
          </p>
        </section>
      </div>
    </Shell>
  );
}

const STAGES = [
  ["nsLeft", "North–south arrow"],
  ["ns", "North–south"],
  ["ewLeft", "East–west arrow"],
  ["ew", "East–west"],
] as const;

function Timings({ periods, site }: { periods: Period[]; site: Site }) {
  return (
    <div
      className={styles.scroll}
      tabIndex={0}
      role="region"
      aria-label="Table, scrolls sideways"
    >
      <table>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Cycle</th>
            {STAGES.map(([key, name]) => (
              <th scope="col" key={key}>
                {name}
              </th>
            ))}
            <th scope="col" className={styles.wide}>
              One cycle
            </th>
          </tr>
        </thead>
        <tbody>
          {periods.map(({ start, end, plan }) => (
            <tr key={start}>
              <th scope="row">
                {clock(start)}–{clock(end)}
              </th>
              <td>{plan.cycle} s</td>
              {STAGES.map(([key]) => (
                <td key={key}>
                  {plan[key] ? `${plan[key].toFixed(0)} s` : "none"}
                </td>
              ))}
              <td className={styles.wide}>
                <div className={styles.bar} aria-hidden="true">
                  {STAGES.filter(([key]) => plan[key]).map(([key]) => (
                    <i
                      key={key}
                      data-stage={key}
                      style={{ width: `${(plan[key] / plan.cycle) * 100}%` }}
                    />
                  ))}
                  <i
                    data-stage="lost"
                    style={{
                      width: `${(lostTime(plan, limits(site)) / plan.cycle) * 100}%`,
                    }}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const W = 760;
const H = 210;
const LEFT = 62;
const BASE = H - 26;

function DelayChart({
  junction,
  site,
  before,
  after,
  compared,
}: {
  junction: Junction;
  site: Site;
  before: Period[];
  after: Period[];
  compared: string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const hours = useMemo(() => {
    const groups = new Map<number, Interval[]>();
    for (const i of junction.day) {
      const h = Math.floor(i.start / 60);
      groups.set(h, [...(groups.get(h) ?? []), i]);
    }
    return [...groups].map(([hour, list]) => {
      const mean = (periods: Period[]) => {
        let waited = 0;
        let vehicles = 0;
        for (const i of list) {
          const r = evaluate(
            planAt(periods, i.start),
            i.flow ?? emptyFlow(),
            site,
          );
          waited += r.vehicleHours * 3600;
          vehicles += r.vehicles;
        }
        return vehicles ? waited / vehicles : 0;
      };
      return { hour, was: mean(before), now: mean(after) };
    });
  }, [junction, site, before, after]);
  if (hours.length < 2) return null;
  const top =
    Math.ceil(Math.max(...hours.flatMap((h) => [h.was, h.now])) / 20) * 20;
  const first = hours[0].hour;
  const span = hours[hours.length - 1].hour - first;
  const x = (hour: number) => LEFT + ((hour - first) / span) * (W - LEFT - 14);
  const y = (value: number) => BASE - (value / top) * (BASE - 12);
  // The count can skip hours, and a line across the gap would invent traffic.
  const path = (key: "was" | "now") =>
    hours
      .map(
        (h, i) =>
          `${i && hours[i - 1].hour === h.hour - 1 ? "L" : "M"}${x(h.hour)} ${y(h[key])}`,
      )
      .join("");
  const shown = at === null ? null : hours[at];
  return (
    <section>
      <h3>Average wait per vehicle, hour by hour</h3>
      <div className={styles.legend}>
        <span>
          <i data-line="was" /> {compared}
        </span>
        <span>
          <i data-line="now" /> ATLAS
        </span>
      </div>
      <div className={styles.chart}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Average wait per vehicle by hour. ${compared} peaks at ${Math.max(...hours.map((h) => h.was)).toFixed(0)} seconds and ATLAS at ${Math.max(...hours.map((h) => h.now)).toFixed(0)}.`}
          onPointerLeave={() => setAt(null)}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const px = ((event.clientX - box.left) / box.width) * W;
            let near = 0;
            hours.forEach((h, i) => {
              if (Math.abs(x(h.hour) - px) < Math.abs(x(hours[near].hour) - px))
                near = i;
            });
            setAt(near);
          }}
        >
          {[0, top / 2, top].map((v) => (
            <g key={v}>
              <line
                x1={LEFT}
                x2={W - 14}
                y1={y(v)}
                y2={y(v)}
                className={styles.grid}
              />
              <text x={LEFT - 8} y={y(v) + 4} textAnchor="end">
                {v} s
              </text>
            </g>
          ))}
          {hours
            .filter((h) => (h.hour - first) % 2 === 0)
            .map((h) => (
              <text
                key={h.hour}
                data-minor={(h.hour - first) % 4 ? "" : undefined}
                x={x(h.hour)}
                y={H - 6}
                textAnchor="middle"
              >
                {h.hour}:00
              </text>
            ))}
          {shown && (
            <line
              x1={x(shown.hour)}
              x2={x(shown.hour)}
              y1={12}
              y2={BASE}
              className={styles.cross}
            />
          )}
          <path d={path("was")} data-line="was" />
          <path d={path("now")} data-line="now" />
          {shown &&
            (["was", "now"] as const).map((k) => (
              <circle
                key={k}
                cx={x(shown.hour)}
                cy={y(shown[k])}
                r={4.5}
                data-line={k}
              />
            ))}
        </svg>
        {shown && (
          <div
            className={styles.tip}
            style={{
              left: `${(x(shown.hour) / W) * 100}%`,
              translate: x(shown.hour) > W / 2 ? "calc(-100% - 12px)" : "12px",
            }}
          >
            <strong>
              {shown.hour}:00–{shown.hour + 1}:00
            </strong>
            <span>
              {compared}: {shown.was.toFixed(0)} s
            </span>
            <span>ATLAS: {shown.now.toFixed(0)} s</span>
          </div>
        )}
      </div>
      <details className={styles.table}>
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Hour</th>
              <th scope="col">{compared}</th>
              <th scope="col">ATLAS</th>
            </tr>
          </thead>
          <tbody>
            {hours.map((h) => (
              <tr key={h.hour}>
                <th scope="row">{h.hour}:00</th>
                <td>{h.was.toFixed(0)} s</td>
                <td>{h.now.toFixed(0)} s</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
