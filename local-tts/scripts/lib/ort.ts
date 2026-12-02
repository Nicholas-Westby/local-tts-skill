// ONNX Runtime sessions, opened the same way for every model.
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { MODELS, SKILL, dep } from "./paths.ts";

export interface Tensor {
  data: Float32Array | BigInt64Array | Uint8Array;
  dims: readonly number[];
}
export interface Session {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, Tensor>): Promise<Record<string, Tensor>>;
}

/** Four threads gave 5 times real time on a 6-core ARM machine (10 times with the 8-bit model); memory does not depend on the count. */
export const defaultThreads = (): number => Math.min(4, availableParallelism());

/** Absolute path of a downloaded model file, or an error that says how to get it. */
export function modelFile(name: string, setupFlag = ""): string {
  const path = join(MODELS, name);
  if (!existsSync(path)) throw new Error(`${path} is missing. Run: node ${join(SKILL, "scripts", "setup.ts")}${setupFlag && " " + setupFlag}`);
  return path;
}

export async function openSession(file: string, threads = defaultThreads()): Promise<Session> {
  const ort = dep("onnxruntime-node");
  // The CPU memory arena is off: on a 23 s clip it costs 45 to 77 MB of peak memory for 3 to 6% more speed.
  return ort.InferenceSession.create(file, {
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    enableCpuMemArena: false,
    logSeverityLevel: 3,
  });
}

export function tensor(type: "float32" | "int64" | "bool", data: Float32Array | BigInt64Array | boolean[], dims: number[]): Tensor {
  const ort = dep("onnxruntime-node");
  return new ort.Tensor(type, data, dims);
}
