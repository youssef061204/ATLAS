import type { Metadata } from "next";
import Link from "next/link";
import { TopBar } from "@/components/perception/top-bar";
import lab from "@/components/perception/lab.module.css";
import css from "./archive.module.css";

export const metadata: Metadata = { title: "ATLAS: earlier experiments" };
const DOCS = "https://github.com/youssef061204/ATLAS/blob/main/docs/";
const groups: [string, [string, string, string][]][] = [
  [
    "Video to simulation",
    [
      [
        "/reality",
        "Lankershim replay",
        "18 minutes of 2005 rooftop footage beside a traffic simulation built from it. The simulated positions are 13.6 m off on average, so it is not a validated twin.",
      ],
      [
        "/ground-truth",
        "Why the twin was wrong",
        "Which vehicles the simulation loses, and which fixes helped or failed.",
      ],
      [
        "/calibration",
        "Twin validation",
        "What was observed in five cities, and what is still missing before a twin could be trusted.",
      ],
      [
        "/workspace",
        "Video workspace",
        "The original aerial clip with tracks and camera setup.",
      ],
    ],
  ],
  [
    "Signal control",
    [
      [
        "/optimization",
        "Cologne and Ingolstadt",
        "A planning controller that cut delay by 65.7% in Cologne and then lost to simpler rules in Ingolstadt.",
      ],
      [
        "/studio",
        "Five-city stress test",
        "2,100 simulations with seven controllers and six kinds of disruption.",
      ],
      [
        "/pilot",
        "Pilot builder",
        "Compare controllers for one site and export the comparison.",
      ],
    ],
  ],
  [
    "Forecasting and analytics",
    [
      [
        "/forecast",
        "Speed forecasts",
        "Five, ten and fifteen minute forecasts on Los Angeles sensors.",
      ],
      [
        "/cities",
        "City counts",
        "Official counts from Toronto, London, Seattle, Austin and Calgary.",
      ],
      [
        "/analytics",
        "Traffic analytics",
        "Counts, queues and dwell times from tracked vehicles.",
      ],
      [
        "/safety",
        "Conflict screening",
        "Close calls estimated from calibrated tracks.",
      ],
    ],
  ],
  [
    "Records",
    [
      [
        "/benchmarks",
        "All benchmark files",
        "Every earlier result, including the failed ones, with raw data.",
      ],
      [
        "/laboratory",
        "Model comparisons",
        "Forecasting and perception ablations.",
      ],
      ["/twin", "3D twin", "Tracked vehicles in a 3D scene."],
      ["/about", "Architecture", "How the services fit together."],
    ],
  ],
];
export default function Archive() {
  return (
    <div className={lab.lab}>
      <TopBar at="archive" />
      <main className={css.page}>
        <h1>Earlier experiments</h1>
        <p>
          These came before the current detector work and keep their original
          scope. Written reports are in the <a href={DOCS}>docs folder</a>.
        </p>
        {groups.map(([title, rows]) => (
          <section key={title}>
            <h2>{title}</h2>
            <ul>
              {rows.map(([href, name, text]) => (
                <li key={href}>
                  <Link href={href}>{name}</Link>
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>
    </div>
  );
}
