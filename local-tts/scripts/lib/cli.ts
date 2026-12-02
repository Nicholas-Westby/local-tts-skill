// Command-line options for the scripts.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { type ParseArgsConfig, parseArgs } from "node:util";

/**
 * parseArgs, plus: --help prints the comment at the top of the script (its manual), and a mistake in the
 * options ends the script with status 2 and one line saying what was wrong.
 */
export function readArgs<T extends ParseArgsConfig>(scriptUrl: string, config: T): ReturnType<typeof parseArgs<T>> {
  const path = fileURLToPath(scriptUrl);
  if (process.argv.slice(2).some((arg) => arg === "--help" || arg === "-h")) {
    const lines = readFileSync(path, "utf8").split("\n");
    console.log(lines.slice(0, lines.findIndex((line) => !line.startsWith("//"))).map((line) => line.replace(/^\/\/ ?/, "")).join("\n"));
    process.exit(0);
  }
  try {
    return parseArgs(config);
  } catch (error) {
    console.error(`${basename(path)}: ${(error as Error).message.split("\n")[0].replace(/\.? To specify.*$/, "")} (--help lists the options)`);
    process.exit(2);
  }
}
