import type { Metadata } from "next";
import { Retime } from "@/components/retime";

export const metadata: Metadata = {
  title: "Retime a traffic signal | ATLAS",
  description:
    "Turn a traffic count into a day of signal timings that keep pedestrians' crossing time.",
};
export default function Page() {
  return <Retime />;
}
