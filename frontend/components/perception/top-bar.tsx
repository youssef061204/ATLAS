import Link from "next/link";
import css from "./lab.module.css";

export function TopBar({ at = "lab" }: { at?: "lab" | "results" | "archive" }) {
  const links = [
    ["lab", "/perception", "Compare"],
    ["results", "/perception/results", "Results"],
    ["archive", "/archive", "Archive"],
  ] as const;
  return (
    <header className={css.top}>
      <Link href="/" className={css.mark} aria-label="ATLAS home">
        ATLAS
      </Link>
      <nav aria-label="Main">
        {links.map(([key, href, label]) => (
          <Link
            key={key}
            href={href}
            aria-current={at === key ? "page" : undefined}
          >
            {label}
          </Link>
        ))}
        <a href="https://github.com/youssef061204/ATLAS">Code</a>
      </nav>
    </header>
  );
}
