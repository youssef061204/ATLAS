# Retiming a traffic signal

The [retiming page](https://atlas-mu-murex.vercel.app/retime) turns a turning movement count (how many vehicles went left, straight and right from each side, and how many people crossed) into signal timings for the day. Everything runs in the browser. An uploaded count never leaves your computer.

## What it does

1. It estimates the wait for each movement with the Highway Capacity Manual's delay formulas, including left turns through gaps and right turns held up by pedestrians.
2. It searches cycle lengths from 50 to 140 seconds, with and without left-turn arrows, for the green times with the least total waiting. Drivers and pedestrians count equally.
3. It splits the day into at most five periods. An extra period has to save at least 1% of the day's waiting.
4. Half of each plan's score comes from a busier day than the one counted, so a quiet side street that grows a little doesn't jam.

Every plan gives pedestrians 7 seconds of walk plus enough time to cross at 1 m/s. Yellow and all-red times follow the speed limit and the width of the junction. To keep a signal in step with its neighbours, fix its cycle length.

## How it was tested

**Data.** Toronto publishes [turning counts](https://open.toronto.ca/dataset/traffic-volumes-at-intersections-for-all-modes/) for its signals. Lanes and speed limits come from OpenStreetMap. 1,831 signals have both.

**Plan on the past, test on the future.** 1,315 signals were counted again more than a year later. Each plan used only the older count and was tested on the newest one. Counts from March 2020 to December 2021 were never used for planning, and 17 signals were dropped because the city's older count has its streets swapped.

**The comparison.** Toronto doesn't publish the timings it runs today. The comparison is a textbook plan from the same older count: Webster's cycle length, green shared by demand, left-turn arrows by the usual volume rule, and morning, midday and afternoon plans designed for their busiest hour. The cycle is lengthened until every movement is below 90% of capacity. Both plans obey the same pedestrian and clearance limits.

**An independent judge.** ATLAS's own formulas would favour its own plans, so the plans were driven in [SUMO](https://eclipse.dev/sumo/), which simulates individual vehicles. Each signal ran three hours: the busiest morning hour, the busiest afternoon hour and the quietest midday hour. Every plan got the same vehicles.

**Tuning was kept apart.** The left-turn formula was fitted to SUMO runs of a made-up junction. 99 signals were used to settle the method. The 421 signals below were run once, after that.

| 421 unseen signals, 1,263 hours | Textbook | Textbook cycle, ATLAS greens | ATLAS |
|---|---:|---:|---:|
| Mean wait per vehicle | 71.0 s | 53.2 s | **47.1 s** |
| Median hour | 25.4 s | 24.1 s | **21.2 s** |
| Hours better than textbook | | 440 | **937** |
| Hours worse than textbook | | 51 | **125** |

The mean fell by 34% (95% interval 27% to 40%, resampling whole signals). Much of that comes from junctions where the textbook plan jams. In the 1,129 hours where the textbook plan kept the wait under 80 s, the mean went from 34.4 s to 30.7 s. An hour counts as better or worse when the difference is more than half a second.

By ATLAS's own formulas, the average wait to cross on foot over all 1,315 signals went from 19.8 s to 18.7 s.

Every result is in [sumo-test.json](../artifacts/retiming/sumo-test.json), and the tuning signals are in [sumo-tuning.json](../artifacts/retiming/sumo-tuning.json).

## Where it loses

- **Lock-ups.** At small junctions with one lane each way, ATLAS's shorter cycles sometimes let opposing left-turning cars block each other for good in SUMO. In ten repeats of the two worst cases this happened in 5 of 60 hours with ATLAS and never with the textbook plan. Real drivers may sort this out, but a longer cycle is the safer choice there.
- **Bad counts.** If the count is wrong, so is the plan. At Kennedy Rd and Progress Ave the older count appears to have its streets swapped, which the automatic check missed. It is still in the results.
- **Overloaded junctions.** When more traffic arrives than the junction can carry, timing helps less and the formulas are least reliable. The city ranking on the page leaves these out.

## Limits

- These are simulations, not street trials. A licensed engineer has to check any plan before it is used.
- Each signal was tested on its own. Timings in step with neighbouring signals were not tested.
- SUMO ran without pedestrians, and with one random seed per hour. Every plan still kept their crossing time.
- 1,110 of the 1,831 signals have estimated turn lanes, because OpenStreetMap doesn't record them. The page says so, and the SUMO test used only signals with mapped lanes.
- Buses, streetcars, cyclists and emergency vehicles get no special treatment.

## Run it again

Download the city's count files for 2010–2019 and 2020–2029 and its signal list into `data/retime`, along with an Overpass export of Toronto's roads that have a `lanes` tag. Then:

```sh
python scripts/retime_prepare.py --source data/retime --output data/retime/sites.json
node scripts/retime_city.mjs data/retime/sites.json data/retime/city.json
python scripts/retime_sumo.py --sites data/retime/sites.json --city data/retime/city.json --exclude artifacts/retiming/sumo-tuning.json --sample 1000 --seeds 1
node scripts/retime_publish.mjs data/retime/sites.json data/retime/city.json
```

## Sources

Contains information licensed under the [Open Government Licence – Toronto](https://open.toronto.ca/open-data-licence/). Lanes and speed limits © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the ODbL.
