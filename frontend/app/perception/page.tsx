import type { Metadata } from "next";
import { PerceptionLab } from "@/components/perception/lab";

export const metadata: Metadata = {
  title: "ATLAS: compare traffic detectors on real footage",
  description:
    "Play real traffic footage, drag between two vehicle detectors, follow any vehicle and jump to the mistakes each model makes.",
};
export default function Page() {
  return <PerceptionLab />;
}
