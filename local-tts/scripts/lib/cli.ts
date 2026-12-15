// Command-line options for the scripts.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { type ParseArgsConfig, parseArgs } from "node:util";

/**
 * --help prints the script's opening comment. Bad options get one line and status 2.
 * Return from the command so Node can finish pending writes to stdout and stderr, even on a slow pipe.
 */
export async function runCli<T extends ParseArgsConfig>(
  scriptUrl: string,
  config: T,
  main: (args: ReturnType<typeof parseArgs<T>>) => number | void | Promise<number | void>,
  failure?: { name: string; code: number },
): Promise<void> {
  const path = fileURLToPath(scriptUrl);
  if (process.argv.slice(2).some((arg) => arg === "--help" || arg === "-h")) {
    const lines = readFileSync(path, "utf8").split("\n");
    console.log(lines.slice(0, lines.findIndex((line) => !line.startsWith("//"))).map((line) => line.replace(/^\/\/ ?/, "")).join("\n"));
    return;
  }
  let args: ReturnType<typeof parseArgs<T>>;
  try {
    args = parseArgs(config);
  } catch (error) {
    console.error(`${basename(path)}: ${(error as Error).message.split("\n")[0].replace(/\.? To specify.*$/, "")} (--help lists the options)`);
    process.exitCode = 2;
    return;
  }
  try {
    process.exitCode = (await main(args)) ?? 0;
  } catch (error) {
    console.error(`${failure?.name ?? basename(path)}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = failure?.code ?? 2;
  }
}
