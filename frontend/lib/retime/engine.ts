/**
 * Signal timing from a turning movement count.
 *
 * Delay and capacity follow the Highway Capacity Manual's method for signalised junctions: uniform
 * plus incremental delay, permitted left turns through gaps, right turns slowed by pedestrians.
 * Every plan keeps the walk time, clearance and minimum green that the junction needs.
 * Flows are vehicles per hour. Times are seconds.
 */
export type Side = "n" | "e" | "s" | "w";
export const SIDES: Side[] = ["n", "e", "s", "w"];
export type Turns = { l: number; t: number; r: number };
/** One count interval, as hourly flows. `peds` are people crossing that leg of the junction. */
export type Flow = {
  cars: Record<Side, Turns>;
  heavy: Record<Side, Turns>;
  peds: Record<Side, number>;
};
/** Approach lanes. Without a left lane, left turns share the first through lane. */
export type Lanes = { left: number; through: number; right: number };
export type Site = {
  lanes: Record<Side, Lanes>;
  speedKmh: { ns: number; ew: number };
  /** Widths pedestrians cross, metres. Worked out from the lanes when absent. */
  crossing?: { ns?: number; ew?: number };
  walkSpeed?: number;
  saturation?: number;
  /** Left-turn arrows the signal heads can show. */
  arrows?: { ns: boolean; ew: boolean };
  minCycle?: number;
  maxCycle?: number;
  /**
   * How far above the count traffic may run on another day, in standard deviations of a count.
   * Half of each plan's score comes from that busier day.
   */
  margin?: number;
  /** Set to keep the junction in step with its neighbours. */
  cycle?: number;
};
/** Greens of the four stages in order. An arrow of 0 means the stage is left out. */
export type Plan = {
  cycle: number;
  nsLeft: number;
  ns: number;
  ewLeft: number;
  ew: number;
};
export type Clearance = { yellow: number; allRed: number };
export type Limits = {
  ns: Clearance;
  ew: Clearance;
  /** Least green for each street: its pedestrians must be able to finish crossing. */
  minNs: number;
  minEw: number;
  walk: number;
  flashNs: number;
  flashEw: number;
  minCycle: number;
  maxCycle: number;
};
export type MovementResult = {
  side: Side;
  group: "left" | "through" | "right";
  flow: number;
  capacity: number;
  ratio: number;
  delay: number;
  queue: number;
};
export type Result = {
  movements: MovementResult[];
  /** Mean seconds per vehicle and per pedestrian. */
  vehicleDelay: number;
  pedDelay: number;
  worstRatio: number;
  vehicles: number;
  peds: number;
  /** Vehicle-hours and pedestrian-hours of delay per hour. */
  vehicleHours: number;
  pedHours: number;
};

export const ARROW_MIN = 6;
export const ARROW_CLEAR = 4; // 3 s amber arrow, 1 s all red
const WALK = 7;
const MARGIN = 2;
const HEAVY = 2; // one truck or bus takes the room of two cars
const PERIOD = 0.25; // hours
// Turning left through gaps, fitted to SUMO runs of one junction at 14 mixes of traffic and timing.
// The manual's 4.5 s gap lets through up to twice as many cars and drops arrows that are needed.
const GAP = 8; // seconds free of oncoming traffic before a driver turns
const FOLLOW = 2.8; // seconds between cars turning in the same gap
const SNEAK = 1.5; // cars that finish turning on the amber
const OPPOSITE: Record<Side, Side> = { n: "s", s: "n", e: "w", w: "e" };
// Traffic from the north drives south: its left turn crosses the east leg, its right turn the west leg.
const LEFT_LEG: Record<Side, Side> = { n: "e", s: "w", e: "s", w: "n" };
const RIGHT_LEG: Record<Side, Side> = { n: "w", s: "e", e: "n", w: "s" };
const isNs = (side: Side) => side === "n" || side === "s";
const laneCount = (l: Lanes) => l.left + l.through + l.right;

export function limits(site: Site): Limits {
  const width = (a: Side, b: Side) =>
    3.3 *
      Math.max(
        laneCount(site.lanes[a]) + site.lanes[b].through,
        laneCount(site.lanes[b]) + site.lanes[a].through,
      ) +
    1;
  // North-south pedestrians cross the east-west street.
  const across = {
    ns: site.crossing?.ns ?? width("e", "w"),
    ew: site.crossing?.ew ?? width("n", "s"),
  };
  const walkSpeed = site.walkSpeed ?? 1;
  const clearance = (kmh: number, metres: number): Clearance => {
    const v = kmh / 3.6;
    return {
      yellow: Math.max(3, Math.ceil((1 + v / 6.1) * 10) / 10),
      allRed: Math.max(1, Math.ceil(((metres + 6) / v) * 10) / 10),
    };
  };
  const flashNs = Math.ceil(across.ns / walkSpeed);
  const flashEw = Math.ceil(across.ew / walkSpeed);
  return {
    ns: clearance(site.speedKmh.ns, across.ns),
    ew: clearance(site.speedKmh.ew, across.ew),
    walk: WALK,
    flashNs,
    flashEw,
    minNs: WALK + flashNs,
    minEw: WALK + flashEw,
    minCycle: site.minCycle ?? 50,
    maxCycle: site.maxCycle ?? 140,
  };
}

/** Seconds of the cycle that no stage can use for green. */
export function lostTime(plan: Pick<Plan, "nsLeft" | "ewLeft">, lim: Limits) {
  return (
    lim.ns.yellow +
    lim.ns.allRed +
    lim.ew.yellow +
    lim.ew.allRed +
    (plan.nsLeft ? ARROW_CLEAR : 0) +
    (plan.ewLeft ? ARROW_CLEAR : 0)
  );
}

export function problems(plan: Plan, site: Site): string[] {
  const lim = limits(site);
  const out: string[] = [];
  const total =
    plan.ns + plan.ew + plan.nsLeft + plan.ewLeft + lostTime(plan, lim);
  if (Math.abs(total - plan.cycle) > 0.51)
    out.push(
      `The greens and clearances add up to ${total.toFixed(0)} s, not ${plan.cycle} s.`,
    );
  if (plan.ns < lim.minNs)
    out.push(
      `North–south green is ${plan.ns.toFixed(0)} s. People crossing need ${lim.minNs} s.`,
    );
  if (plan.ew < lim.minEw)
    out.push(
      `East–west green is ${plan.ew.toFixed(0)} s. People crossing need ${lim.minEw} s.`,
    );
  for (const [name, green] of [
    ["North–south", plan.nsLeft],
    ["East–west", plan.ewLeft],
  ] as const)
    if (green > 0 && green < ARROW_MIN)
      out.push(`${name} left arrow is shorter than ${ARROW_MIN} s.`);
  return out;
}

const pcu = (flow: Flow, side: Side, turn: keyof Turns) =>
  flow.cars[side][turn] + HEAVY * flow.heavy[side][turn];
const count = (flow: Flow, side: Side, turn: keyof Turns) =>
  flow.cars[side][turn] + flow.heavy[side][turn];

/** Share of turning capacity left while pedestrians cross the leg being entered. */
function pedFactor(peds: number, cycle: number, green: number) {
  const during = Math.min(5000, (peds * cycle) / green);
  const occupied =
    during <= 1000 ? during / 2000 : Math.min(0.9, 0.4 + during / 10000);
  return 1 - 0.6 * occupied;
}

function controlDelay(
  flow: number,
  capacity: number,
  green: number,
  cycle: number,
) {
  const x = flow / capacity;
  const share = Math.min(1, green / cycle);
  const uniform =
    (0.5 * cycle * (1 - share) ** 2) / (1 - Math.min(1, x) * share);
  const random =
    900 *
    PERIOD *
    (x - 1 + Math.sqrt((x - 1) ** 2 + (4 * x) / (capacity * PERIOD)));
  return uniform + random;
}

export function evaluate(plan: Plan, flow: Flow, site: Site): Result {
  const s0 = (site.saturation ?? 1900) * 0.95;
  const { cycle } = plan;
  const movements: MovementResult[] = [];
  let vehicles = 0;
  let total = 0;
  let worst = 0;
  const add = (
    side: Side,
    group: MovementResult["group"],
    cars: number,
    units: number,
    capacity: number,
    green: number,
  ) => {
    if (cars <= 0) return;
    const cap = Math.max(capacity, 1);
    const x = units / cap;
    const delay = controlDelay(units, cap, green, cycle);
    movements.push({
      side,
      group,
      flow: cars,
      capacity: (cap * cars) / units,
      ratio: x,
      delay,
      queue:
        ((cars / 3600) * (cycle - green)) /
          Math.max(0.1, 1 - Math.min(1, x) * (green / cycle)) +
        Math.max(0, (units - cap) * PERIOD),
    });
    vehicles += cars;
    total += cars * delay;
    worst = Math.max(worst, x);
  };
  for (const side of SIDES) {
    const lanes = site.lanes[side];
    const green = isNs(side) ? plan.ns : plan.ew;
    // An arrow only helps traffic that has its own left lane.
    const arrow = lanes.left > 0 ? (isNs(side) ? plan.nsLeft : plan.ewLeft) : 0;
    const other = OPPOSITE[side];
    const opposing = pcu(flow, other, "t") + pcu(flow, other, "r");
    const opposingLanes = Math.max(1, site.lanes[other].through);
    // Left turns wait for the opposing queue to clear, then use gaps. A few go on the amber.
    const q = Math.min(opposing / (opposingLanes * s0), 0.95);
    const clear = Math.min(green, (q * (cycle - green)) / (1 - q));
    const open = green - clear;
    const gaps =
      opposing > 0
        ? (opposing * Math.exp((-opposing * GAP) / 3600)) /
          (1 - Math.exp((-opposing * FOLLOW) / 3600))
        : 3600 / FOLLOW;
    const permitted =
      (Math.min(gaps, s0) *
        open *
        pedFactor(flow.peds[LEFT_LEG[side]], cycle, green)) /
        cycle +
      (SNEAK * 3600) / cycle;
    const arrowCapacity = (s0 * 0.95 * arrow) / cycle;
    const left = pcu(flow, side, "l");
    const through = pcu(flow, side, "t");
    const right = pcu(flow, side, "r");
    const rightFactor =
      0.85 * pedFactor(flow.peds[RIGHT_LEG[side]], cycle, green);
    const leftCapacity = permitted + arrowCapacity * Math.max(1, lanes.left);
    if (lanes.left > 0)
      add(
        side,
        "left",
        count(flow, side, "l"),
        left,
        leftCapacity,
        arrow + open,
      );
    if (lanes.right > 0)
      add(
        side,
        "right",
        count(flow, side, "r"),
        right,
        (lanes.right * s0 * rightFactor * green) / cycle,
        green,
      );
    const n = Math.max(1, lanes.through);
    const shared = lanes.left > 0 ? 0 : left;
    const laneCapacity = (s0 * green) / cycle;
    // Turning vehicles hold the lane longer, so count them as more than one car going straight.
    const leftLoad = shared * Math.max(1, laneCapacity / leftCapacity);
    const rightLoad = lanes.right > 0 ? 0 : right / rightFactor;
    const load = Math.max(
      (leftLoad + through + rightLoad) / n,
      leftLoad,
      rightLoad,
    );
    const units = shared + through + (lanes.right > 0 ? 0 : right);
    const cars =
      count(flow, side, "t") +
      (lanes.left > 0 ? 0 : count(flow, side, "l")) +
      (lanes.right > 0 ? 0 : count(flow, side, "r"));
    if (units > 0)
      add(side, "through", cars, units, (units * laneCapacity) / load, green);
  }
  const lim = limitsOf(site);
  // People may start walking until the flashing hand.
  const pedWait = (walk: number) => (cycle - walk) ** 2 / (2 * cycle);
  const nsPeds = flow.peds.e + flow.peds.w;
  const ewPeds = flow.peds.n + flow.peds.s;
  const pedTotal =
    nsPeds * pedWait(Math.max(0, plan.ns - lim.flashNs) + 4) +
    ewPeds * pedWait(Math.max(0, plan.ew - lim.flashEw) + 4);
  const peds = nsPeds + ewPeds;
  return {
    movements,
    vehicles,
    peds,
    vehicleDelay: vehicles ? total / vehicles : 0,
    pedDelay: peds ? pedTotal / peds : 0,
    worstRatio: worst,
    vehicleHours: total / 3600,
    pedHours: pedTotal / 3600,
  };
}

function arrowsOf(site: Site) {
  const allowed = site.arrows ?? { ns: true, ew: true };
  const lane = (a: Side, b: Side) =>
    site.lanes[a].left + site.lanes[b].left > 0;
  return { ns: allowed.ns && lane("n", "s"), ew: allowed.ew && lane("e", "w") };
}

const known = new WeakMap<Site, Limits>();
function limitsOf(site: Site) {
  let lim = known.get(site);
  if (!lim) known.set(site, (lim = limits(site)));
  return lim;
}

/** What the search minimises: hours lost by drivers and pedestrians together, summed over intervals. */
export function cost(plan: Plan, flows: Flow[], site: Site) {
  let sum = 0;
  for (const flow of flows) {
    const r = evaluate(plan, flow, site);
    sum += r.vehicleHours + r.pedHours;
  }
  return sum;
}

/** The counted traffic, and the same traffic on a busier day. Small flows can grow the most. */
function busier(flows: Flow[], site: Site): Flow[] {
  const z = site.margin ?? MARGIN;
  if (!z) return flows;
  const grow = (v: number) => v + 2 * z * Math.sqrt(v);
  const turns = (x: Turns) => ({ l: grow(x.l), t: grow(x.t), r: grow(x.r) });
  const all = (x: Flow["cars"]) => ({
    n: turns(x.n),
    e: turns(x.e),
    s: turns(x.s),
    w: turns(x.w),
  });
  return [
    ...flows,
    ...flows.map((f) => ({ cars: all(f.cars), heavy: f.heavy, peds: f.peds })),
  ];
}

type Stage = "nsLeft" | "ns" | "ewLeft" | "ew";

/** Best greens for one cycle length and one choice of arrows, or null if they don't fit. */
function splits(
  cycle: number,
  nsArrow: boolean,
  ewArrow: boolean,
  flows: Flow[],
  site: Site,
) {
  const lim = limitsOf(site);
  const floor: Record<Stage, number> = {
    nsLeft: nsArrow ? ARROW_MIN : 0,
    ns: lim.minNs,
    ewLeft: ewArrow ? ARROW_MIN : 0,
    ew: lim.minEw,
  };
  const spare =
    cycle -
    lostTime(floor, lim) -
    floor.nsLeft -
    floor.ns -
    floor.ewLeft -
    floor.ew;
  if (spare < 0) return null;
  const stages = (["nsLeft", "ns", "ewLeft", "ew"] as Stage[]).filter(
    (s) => floor[s] > 0,
  );
  let best: Plan = {
    cycle,
    ...floor,
    ns: floor.ns + spare / 2,
    ew: floor.ew + spare / 2,
  };
  let value = cost(best, flows, site);
  for (let step = Math.max(1, spare / 4); ; step = Math.max(1, step / 2)) {
    for (let moved = true; moved;) {
      moved = false;
      for (const from of stages)
        for (const to of stages) {
          if (from === to || best[from] - step < floor[from] - 1e-9) continue;
          const next = {
            ...best,
            [from]: best[from] - step,
            [to]: best[to] + step,
          };
          const c = cost(next, flows, site);
          if (c < value - 1e-9) {
            best = next;
            value = c;
            moved = true;
          }
        }
    }
    if (step === 1) break;
  }
  return { plan: best, cost: value };
}

/** Whole seconds, with the remainder on the busier main stage. */
function whole(plan: Plan, site: Site): Plan {
  const lim = limitsOf(site);
  const p = {
    ...plan,
    nsLeft: Math.round(plan.nsLeft),
    ewLeft: Math.round(plan.ewLeft),
  };
  let room = plan.cycle - lostTime(p, lim) - p.nsLeft - p.ewLeft;
  for (const arrow of ["nsLeft", "ewLeft"] as const)
    if (room < lim.minNs + lim.minEw && p[arrow] > ARROW_MIN) {
      p[arrow]--;
      room++;
    }
  p.ns = Math.min(
    Math.max(lim.minNs, Math.round(plan.ns)),
    Math.floor(room - lim.minEw),
  );
  p.ew = Math.round((room - p.ns) * 10) / 10;
  return p;
}

export function optimize(counted: Flow[], site: Site): Plan {
  const flows = busier(counted, site);
  const lim = limitsOf(site);
  const arrows = arrowsOf(site);
  let best: { plan: Plan; cost: number } | null = null;
  const tried = new Set<number>();
  const attempt = (cycle: number) => {
    if (tried.has(cycle)) return;
    tried.add(cycle);
    for (const ns of arrows.ns ? [false, true] : [false])
      for (const ew of arrows.ew ? [false, true] : [false]) {
        const found = splits(cycle, ns, ew, flows, site);
        if (!found) continue;
        const plan = whole(found.plan, site);
        const c = cost(plan, flows, site);
        if (!best || c < best.cost) best = { plan, cost: c };
      }
  };
  if (site.cycle) attempt(site.cycle);
  else {
    for (let c = lim.minCycle; c < lim.maxCycle; c += 15) attempt(c);
    attempt(lim.maxCycle);
    const near = (best as { plan: Plan } | null)?.plan.cycle;
    if (near)
      for (const c of [near - 10, near - 5, near + 5, near + 10])
        if (c >= lim.minCycle && c <= lim.maxCycle) attempt(c);
  }
  if (!best)
    throw new Error(
      "No safe plan fits: people need more time to cross than the longest cycle allows.",
    );
  return (best as { plan: Plan }).plan;
}

/**
 * The textbook method, used as the comparison: Webster's cycle, green in proportion to the critical
 * flows, and an arrow where the usual volume rule asks for one. It keeps the same safety limits.
 */
export function webster(flows: Flow[], site: Site): Plan {
  const lim = limitsOf(site);
  const s0 = (site.saturation ?? 1900) * 0.95;
  const mean = average(flows);
  const arrows = arrowsOf(site);
  const street = (a: Side, b: Side, allowed: boolean) => {
    let arrow = false;
    let left = 0;
    let main = 0;
    for (const side of [a, b]) {
      const lanes = site.lanes[side];
      const l = pcu(mean, side, "l");
      const other = OPPOSITE[side];
      const against =
        (pcu(mean, other, "t") + pcu(mean, other, "r")) /
        Math.max(1, site.lanes[other].through);
      if (allowed && lanes.left > 0 && (l >= 240 || l * against >= 50000))
        arrow = true;
      left = Math.max(left, l / (s0 * 0.95 * Math.max(1, lanes.left)));
      main = Math.max(
        main,
        (pcu(mean, side, "t") +
          (lanes.right ? 0 : pcu(mean, side, "r")) +
          (lanes.left ? 0 : l * leftEquivalent(against))) /
          (s0 * Math.max(1, lanes.through)),
      );
    }
    return { arrow, left: arrow ? left : 0, main };
  };
  const ns = street("n", "s", arrows.ns);
  const ew = street("e", "w", arrows.ew);
  const make = (cycle: number): Plan | null => {
    const lost = lostTime(
      { nsLeft: ns.arrow ? 1 : 0, ewLeft: ew.arrow ? 1 : 0 },
      lim,
    );
    const green = cycle - lost;
    const sum = ns.left + ns.main + ew.left + ew.main || 1;
    const nsLeft = ns.arrow
      ? Math.max(ARROW_MIN, Math.round((green * ns.left) / sum))
      : 0;
    const ewLeft = ew.arrow
      ? Math.max(ARROW_MIN, Math.round((green * ew.left) / sum))
      : 0;
    const room = green - nsLeft - ewLeft;
    if (room < lim.minNs + lim.minEw) return null;
    const share = ns.main / (ns.main + ew.main || 1);
    return whole(
      {
        cycle,
        nsLeft,
        ewLeft,
        ns: Math.min(
          room - lim.minEw,
          Math.max(lim.minNs, room * (ns.main + ew.main ? share : 0.5)),
        ),
        ew: 0,
      },
      site,
    );
  };
  const lost = lostTime(
    { nsLeft: ns.arrow ? 1 : 0, ewLeft: ew.arrow ? 1 : 0 },
    lim,
  );
  const y = Math.min(0.9, ns.left + ns.main + ew.left + ew.main);
  let cycle =
    site.cycle ??
    Math.min(
      lim.maxCycle,
      Math.max(lim.minCycle, Math.ceil((1.5 * lost + 5) / (1 - y) / 5) * 5),
    );
  // Crossing times can leave the busy street short of green, so lengthen the cycle until every
  // movement runs below 90% of capacity, as engineers do. Failing that, take the least crowded.
  let least: { plan: Plan; ratio: number } | null = null;
  for (; cycle <= lim.maxCycle; cycle += 5) {
    const plan = make(cycle);
    if (plan) {
      const ratio = evaluate(plan, mean, site).worstRatio;
      if (!least || ratio < least.ratio) least = { plan, ratio };
      if (ratio <= 0.9) break;
    }
    if (site.cycle) break;
  }
  if (least) return least.plan;
  return optimize(flows, { ...site, arrows: { ns: false, ew: false } });
}

/** The textbook day: morning, midday and afternoon plans, each designed for its busiest hour. */
export function textbookDay(intervals: Interval[], site: Site): Period[] {
  const size = (i: Interval) =>
    SIDES.reduce(
      (sum, side) =>
        sum +
        count(i.flow, side, "l") +
        count(i.flow, side, "t") +
        count(i.flow, side, "r"),
      0,
    );
  const out: Period[] = [];
  for (const [start, end] of [
    [0, 600],
    [600, 900],
    [900, 1440],
  ]) {
    const part = intervals.filter((i) => i.start >= start && i.start < end);
    if (!part.length) continue;
    const length = Math.max(1, Math.round(1 / (part[0].hours ?? 0.25)));
    let busiest = part.slice(0, length);
    let most = -1;
    for (let k = 0; k + length <= part.length; k++) {
      const hour = part.slice(k, k + length);
      const total = hour.reduce((sum, i) => sum + size(i), 0);
      if (total > most) [most, busiest] = [total, hour];
    }
    out.push({
      start,
      end,
      plan: webster(
        busiest.map((i) => i.flow),
        site,
      ),
    });
  }
  return out;
}

/** Cars going straight that one left turn is worth in a shared lane, by opposing flow per lane. */
function leftEquivalent(against: number) {
  const table = [
    [0, 1.1],
    [200, 2.5],
    [400, 4],
    [600, 6],
    [800, 9],
    [1000, 13],
    [1200, 15],
  ];
  const i = table.findIndex(([v]) => v >= against);
  if (i < 0) return 15;
  if (i === 0) return 1.1;
  const [[v0, e0], [v1, e1]] = [table[i - 1], table[i]];
  return e0 + ((e1 - e0) * (against - v0)) / (v1 - v0);
}

export function average(flows: Flow[]): Flow {
  const out = emptyFlow();
  for (const f of flows)
    for (const side of SIDES) {
      for (const turn of ["l", "t", "r"] as const) {
        out.cars[side][turn] += f.cars[side][turn] / flows.length;
        out.heavy[side][turn] += f.heavy[side][turn] / flows.length;
      }
      out.peds[side] += f.peds[side] / flows.length;
    }
  return out;
}

export function emptyFlow(): Flow {
  const turns = () => ({ l: 0, t: 0, r: 0 });
  return {
    cars: { n: turns(), e: turns(), s: turns(), w: turns() },
    heavy: { n: turns(), e: turns(), s: turns(), w: turns() },
    peds: { n: 0, e: 0, s: 0, w: 0 },
  };
}

/** `start` is minutes after midnight. `hours` is the length, a quarter of an hour when absent. */
export type Interval = { start: number; flow: Flow; hours?: number };
export type Period = { start: number; end: number; plan: Plan };

/**
 * Splits the day into at most `most` periods with a plan each. A period must save at least
 * `worth` of the day's delay to be added, because every plan is one more thing to maintain.
 */
export function daySchedule(
  intervals: Interval[],
  site: Site,
  { most = 5, worth = 0.01 } = {},
): Period[] {
  const hours = new Map<number, Flow[]>();
  for (const i of intervals) {
    const h = Math.floor(i.start / 60);
    hours.set(h, [...(hours.get(h) ?? []), i.flow]);
  }
  const keys = [...hours.keys()].sort((a, b) => a - b);
  const flows = keys.map((k) => hours.get(k)!);
  const n = keys.length;
  // Good plans for single hours and for longer stretches. Each is scored once on every hour.
  const pool: Plan[] = [];
  for (const length of [1, 3, n])
    for (let a = 0; a + length <= n; a += length === 1 ? 1 : 2)
      pool.push(optimize([average(flows.slice(a, a + length).flat())], site));
  const table = pool.map((plan) => {
    const sums = [0];
    for (const hour of flows)
      sums.push(sums.at(-1)! + cost(plan, busier(hour, site), site));
    return sums;
  });
  const block = (a: number, b: number) => {
    let pick = 0;
    let least = Infinity;
    table.forEach((sums, i) => {
      if (sums[b] - sums[a] < least) {
        least = sums[b] - sums[a];
        pick = i;
      }
    });
    return { cost: least, plan: pool[pick] };
  };
  // best[k][b]: least cost of the first b hours in k periods
  const best = [Array.from({ length: n + 1 }, (_, b) => (b ? Infinity : 0))];
  const cut: number[][] = [[]];
  for (let k = 1; k <= Math.min(most, n); k++) {
    best.push(new Array(n + 1).fill(Infinity));
    cut.push([]);
    for (let b = k; b <= n; b++)
      for (let a = k - 1; a < b; a++) {
        const c = best[k - 1][a] + block(a, b).cost;
        if (c < best[k][b]) {
          best[k][b] = c;
          cut[k][b] = a;
        }
      }
  }
  let k = 1;
  while (
    k + 1 < best.length &&
    best[k][n] - best[k + 1][n] > worth * best[1][n]
  )
    k++;
  const out: Period[] = [];
  for (let b = n; k > 0; k--) {
    const a = cut[k][b];
    const own = busier(flows.slice(a, b).flat(), site);
    const start = block(a, b);
    // Settle the greens on the period's real intervals instead of its average.
    const tuned = splits(
      start.plan.cycle,
      start.plan.nsLeft > 0,
      start.plan.ewLeft > 0,
      own,
      site,
    );
    const plan = tuned ? whole(tuned.plan, site) : start.plan;
    out.unshift({
      start: keys[a] * 60,
      end: (b < n ? keys[b] : keys[n - 1] + 1) * 60,
      plan: cost(plan, own, site) < start.cost ? plan : start.plan,
    });
    b = a;
  }
  return out;
}

export function planAt(periods: Period[], minute: number): Plan {
  let plan = periods[0].plan;
  for (const p of periods) if (p.start <= minute) plan = p.plan;
  return plan;
}

/** Total delay of a schedule over a day of counts. */
export function dayTotals(
  periods: Period[],
  intervals: Interval[],
  site: Site,
) {
  let vehicleHours = 0;
  let pedHours = 0;
  let vehicles = 0;
  let peds = 0;
  for (const i of intervals) {
    const r = evaluate(planAt(periods, i.start), i.flow, site);
    const hours = i.hours ?? 0.25;
    vehicleHours += r.vehicleHours * hours;
    pedHours += r.pedHours * hours;
    vehicles += r.vehicles * hours;
    peds += r.peds * hours;
  }
  return {
    vehicleHours,
    pedHours,
    vehicles,
    peds,
    vehicleDelay: vehicles ? (vehicleHours * 3600) / vehicles : 0,
    pedDelay: peds ? (pedHours * 3600) / peds : 0,
  };
}
