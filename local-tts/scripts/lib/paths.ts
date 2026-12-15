// Where things live. The skill folder holds only code and small data, so it can be read-only;
// everything downloaded or installed (npm packages, models) goes under HOME.
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const ASSETS = join(SKILL, "assets");
export const HOME = resolve(process.env.LOCAL_TTS_HOME || join(homedir(), ".cache", "local-tts"));
export const MODELS = join(HOME, "models");

const requireFromHome = createRequire(join(HOME, "package.json"));

/** Load an npm package that setup.ts installed under HOME. */
export function dep<T = any>(name: string): T {
  try {
    return requireFromHome(name) as T;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") throw cause;
    throw new Error(`${name} is not installed in ${HOME}. Run: node ${join(SKILL, "scripts", "setup.ts")}`);
  }
}
