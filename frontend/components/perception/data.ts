"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export const BASE = "/perception/";
export type ModelInfo = {
  id: string;
  name: string;
  about: string;
  imgsz: number;
};
export type Moment = {
  type: "missed" | "false" | "switch" | "only";
  model: string;
  frame: number;
  end: number;
  track?: number;
  truth?: number;
  box: [number, number, number, number];
};
/** id, x, y, width, height, confidence %, 1 when it matches a labelled vehicle */
export type Found = [number, number, number, number, number, number, number];
/** id, x, y, width, height, % hidden, bit per model that found it */
export type Labelled = [number, number, number, number, number, number, number];
export type Frame = { m: Record<string, Found[]>; g?: Labelled[] };
export type Failure = {
  title: string;
  text: string;
  scene: string;
  t: number;
  model: string;
  track?: number;
  experiment: string;
};
export type SceneSummary = {
  id: string;
  title: string;
  place: string;
  condition: string;
  ground_truth: boolean;
  video: string | null;
};
export type Index = {
  models: ModelInfo[];
  scenes: SceneSummary[];
  failures?: Failure[];
};
export type Scene = SceneSummary & {
  fps: number;
  width: number;
  height: number;
  frames: number;
  chunk_frames: number;
  chunks: number;
  paths: [number, number][][];
  events: Moment[];
  plan?: { matrix: number[]; width: number; length: number };
  totals: Record<
    string,
    Partial<Record<"found" | "missed" | "false" | "identity_switches", number>>
  >;
  credit?: { by: string; license: string; url: string };
};

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url}`);
  return response.json() as Promise<T>;
}
export const loadIndex = () => read<Index>(BASE + "index.json");
export const loadScene = (id: string) => read<Scene>(`${BASE}${id}/scene.json`);

/** Loads only the part of the recording around the current frame. */
export function useFrames(scene: Scene | null) {
  const store = useRef(new Map<string, Frame[] | "loading">());
  const [version, setVersion] = useState(0);
  const key = scene?.id;
  const want = useCallback(
    (chunk: number) => {
      if (!scene || chunk < 0 || chunk >= scene.chunks) return;
      const name = `${scene.id}/${String(chunk).padStart(3, "0")}`;
      if (store.current.has(name)) return;
      store.current.set(name, "loading");
      read<Frame[]>(`${BASE}${name}.json`)
        .then((rows) => {
          store.current.set(name, rows);
          setVersion((v) => v + 1);
        })
        .catch(() => store.current.delete(name));
    },
    [scene],
  );
  const at = useCallback(
    (number: number): Frame | null => {
      if (!scene) return null;
      const rows = store.current.get(
        `${scene.id}/${String(Math.floor(number / scene.chunk_frames)).padStart(3, "0")}`,
      );
      return Array.isArray(rows)
        ? (rows[number % scene.chunk_frames] ?? null)
        : null;
    },
    [scene],
  );
  useEffect(() => {
    want(0);
  }, [key, want]);
  return { at, want, version };
}

export const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;
