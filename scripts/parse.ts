import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildLightweightTree, findFigFile, parseFigFile } from "./lib/fig-parser.js";

function parseArgs(argv: string[]): { input?: string; maxDepth: number } {
  let input: string | undefined;
  let maxDepth = 3;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "--input" || arg === "-i") && argv[i + 1]) {
      input = argv[++i];
    } else if (arg === "--max-depth" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed >= 1) {
        maxDepth = parsed;
      }
    }
  }
  return { input, maxDepth };
}

export async function runParse(options?: { input?: string; maxDepth?: number; projectRoot?: string }) {
  const projectRoot = options?.projectRoot ?? process.cwd();
  const figPath = findFigFile(projectRoot, options?.input);

  if (!figPath) {
    throw new Error(
      "No .fig file found. Place a .fig file in design/*.fig or pass --input <path> (or FIG_FILE=<path>).",
    );
  }

  const imagesOutputDir = path.join(projectRoot, "src", "assets", "images");
  const tmpDir = path.join(projectRoot, "tmp");
  mkdirSync(tmpDir, { recursive: true });

  const startMs = Date.now();
  const parsed = parseFigFile(figPath, {
    imagesOutputDir,
    extractImages: true,
  });

  const lightweight = buildLightweightTree(parsed, options?.maxDepth ?? 3);
  const treeOutPath = path.join(tmpDir, "canvas-tree.json");
  writeFileSync(treeOutPath, JSON.stringify(lightweight, null, 2) + "\n", "utf8");

  const manifestPath = path.join(tmpDir, "images-manifest.json");
  writeFileSync(manifestPath, JSON.stringify(parsed.imageFiles, null, 2) + "\n", "utf8");

  const elapsed = Date.now() - startMs;
  console.log(
    `[parse] Parsed "${parsed.sourceFile}" in ${elapsed}ms -> tmp/canvas-tree.json (${parsed.canvases.length} canvases, ${parsed.totalNodeCount} nodes, ${parsed.imageCount} images extracted to src/assets/images/)`,
  );

  return { parsed, lightweight, treeOutPath };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  const args = parseArgs(process.argv.slice(2));
  runParse(args).catch((err) => {
    console.error("[parse] Error:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
