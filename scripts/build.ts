import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { runGenerate, type GenerateOptions } from "./generate.js";

function runEleventyBuild(projectRoot: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const bin = path.join(
      projectRoot,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "eleventy.cmd" : "eleventy",
    );
    const child = spawn(bin, [], {
      cwd: projectRoot,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Eleventy exited with code ${code}`));
    });
  });
}

function parseCliArgs(argv: string[]): GenerateOptions {
  const opts: GenerateOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "--input" || arg === "-i") && argv[i + 1]) {
      opts.input = argv[++i];
    } else if ((arg === "--mapping" || arg === "-m") && argv[i + 1]) {
      opts.mappingPath = argv[++i];
    } else if (arg === "--fixture" && argv[i + 1]) {
      opts.fixturePath = argv[++i];
    }
  }
  return opts;
}

export async function runBuild(options: GenerateOptions = {}) {
  const projectRoot = options.projectRoot ?? process.cwd();
  await runGenerate({ ...options, projectRoot });
  rmSync(path.join(projectRoot, "dist"), { recursive: true, force: true });
  console.log("[build] Running Eleventy static site build -> dist/ ...");
  await runEleventyBuild(projectRoot);
  console.log("[build] Complete. Output written to dist/");
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  runBuild(parseCliArgs(process.argv.slice(2))).catch((err) => {
    console.error("[build] Error:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
