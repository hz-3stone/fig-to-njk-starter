import { spawn } from "node:child_process";
import path from "node:path";
import chokidar from "chokidar";
import { runGenerate, type GenerateOptions } from "./generate.js";

function parseCliArgs(argv: string[]): GenerateOptions & { port: string } {
  const opts: GenerateOptions & { port: string } = { port: process.env.PORT || "8080" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "--input" || arg === "-i") && argv[i + 1]) {
      opts.input = argv[++i];
    } else if ((arg === "--mapping" || arg === "-m") && argv[i + 1]) {
      opts.mappingPath = argv[++i];
    } else if (arg === "--port" && argv[i + 1]) {
      opts.port = argv[++i];
    }
  }
  return opts;
}

async function main() {
  const projectRoot = process.cwd();
  const args = parseCliArgs(process.argv.slice(2));

  // Initial generation before starting Eleventy dev server
  await runGenerate({
    projectRoot,
    input: args.input,
    mappingPath: args.mappingPath,
  });

  const watchTargets = [
    path.join(projectRoot, "design"),
    path.join(projectRoot, "config", "fig-mapping.json"),
  ];
  if (args.input) {
    watchTargets.push(path.isAbsolute(args.input) ? args.input : path.resolve(projectRoot, args.input));
  }

  let running = false;
  let queued = false;
  let timer: NodeJS.Timeout | null = null;

  const triggerRegenerate = (reason: string) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      if (running) {
        queued = true;
        return;
      }
      running = true;
      console.log(`[dev] Detected change (${reason}). Regenerating Nunjucks & CSS...`);
      try {
        await runGenerate({
          projectRoot,
          input: args.input,
          mappingPath: args.mappingPath,
        });
      } catch (err) {
        console.error("[dev] Regeneration failed:", err instanceof Error ? err.message : err);
      } finally {
        running = false;
        if (queued) {
          queued = false;
          triggerRegenerate("queued change");
        }
      }
    }, 250);
  };

  const watcher = chokidar.watch(watchTargets, {
    ignoreInitial: true,
    awaitWriteFinish: {
      stabilityThreshold: 400,
      pollInterval: 100,
    },
  });

  watcher.on("all", (event, filePath) => {
    const rel = path.relative(projectRoot, filePath);
    if (rel.startsWith("design/") && !filePath.toLowerCase().endsWith(".fig")) {
      return;
    }
    triggerRegenerate(`${event}: ${rel}`);
  });

  const eleventyBin = path.join(
    projectRoot,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "eleventy.cmd" : "eleventy",
  );

  console.log(`[dev] Watching design/*.fig & config/fig-mapping.json (Eleventy on port ${args.port})...`);
  const eleventyProc = spawn(eleventyBin, ["--serve", `--port=${args.port}`], {
    cwd: projectRoot,
    stdio: "inherit",
  });

  const shutdown = () => {
    watcher.close().catch(() => {});
    eleventyProc.kill("SIGTERM");
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  eleventyProc.on("exit", (code) => {
    watcher.close().catch(() => {});
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error("[dev] Fatal error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
