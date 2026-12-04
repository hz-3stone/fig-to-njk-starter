import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildFallbackMapping } from "./lib/fallback-mapping.js";
import { buildLightweightTree, findFigFile, parseFigFile } from "./lib/fig-parser.js";
import { generateSiteFromParsedFig } from "./lib/njk-generator.js";
import type { FigMappingConfig, NormalizedNode, ParsedFigDocument } from "./lib/types.js";

function hydrateNodeIndex(parsed: ParsedFigDocument): ParsedFigDocument {
  if (!parsed.nodeIndex || Object.keys(parsed.nodeIndex).length === 0) {
    const index: Record<string, NormalizedNode> = {};
    const visit = (node: NormalizedNode) => {
      if (!index[node.id]) index[node.id] = node;
      for (const child of node.children ?? []) {
        visit(child);
      }
    };
    for (const canvas of parsed.canvases ?? []) {
      for (const child of canvas.children ?? []) {
        visit(child);
      }
    }
    parsed.nodeIndex = index;
  }
  return parsed;
}

function cleanOldPageTemplates(srcDir: string): void {
  if (!existsSync(srcDir)) return;
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === "_includes" || entry.name === "_data" || entry.name === "assets") {
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".njk")) {
      rmSync(path.join(srcDir, entry.name), { force: true });
    } else if (entry.isDirectory()) {
      rmSync(path.join(srcDir, entry.name), { recursive: true, force: true });
    }
  }
}

export interface GenerateOptions {
  projectRoot?: string;
  input?: string;
  mappingPath?: string;
  fixturePath?: string;
  writeLightweightTree?: boolean;
}

export function loadParsedInput(options: GenerateOptions): {
  parsed: ParsedFigDocument;
  usedFixture: boolean;
} {
  const projectRoot = options.projectRoot ?? process.cwd();

  if (options.fixturePath) {
    const resolved = path.isAbsolute(options.fixturePath)
      ? options.fixturePath
      : path.resolve(projectRoot, options.fixturePath);
    const parsed = hydrateNodeIndex(JSON.parse(readFileSync(resolved, "utf8")) as ParsedFigDocument);
    return { parsed, usedFixture: true };
  }

  const figPath = findFigFile(projectRoot, options.input);
  if (figPath) {
    const imagesOutputDir = path.join(projectRoot, "src", "assets", "images");
    const parsed = parseFigFile(figPath, {
      imagesOutputDir,
      extractImages: true,
    });
    return { parsed, usedFixture: false };
  }

  const defaultFixture = path.join(projectRoot, "fixtures", "sample-parsed.json");
  if (existsSync(defaultFixture)) {
    console.log(
      "[generate] No design/*.fig found; falling back to sample fixture (fixtures/sample-parsed.json).",
    );
    const parsed = hydrateNodeIndex(JSON.parse(readFileSync(defaultFixture, "utf8")) as ParsedFigDocument);
    return { parsed, usedFixture: true };
  }

  throw new Error("No .fig file found in design/*.fig and no sample fixture available.");
}

export function loadMappingConfig(
  projectRoot: string,
  parsed: ParsedFigDocument,
  usedFixture: boolean,
  explicitMappingPath?: string,
): { config: FigMappingConfig; source: string } {
  const defaultMappingPath = path.join(projectRoot, "config", "fig-mapping.json");
  const candidate = explicitMappingPath
    ? path.isAbsolute(explicitMappingPath)
      ? explicitMappingPath
      : path.resolve(projectRoot, explicitMappingPath)
    : defaultMappingPath;

  if (existsSync(candidate)) {
    const config = JSON.parse(readFileSync(candidate, "utf8")) as FigMappingConfig;
    return { config, source: path.relative(projectRoot, candidate) };
  }

  if (usedFixture) {
    const fixtureMapping = path.join(projectRoot, "fixtures", "sample-mapping.json");
    if (existsSync(fixtureMapping)) {
      const config = JSON.parse(readFileSync(fixtureMapping, "utf8")) as FigMappingConfig;
      return { config, source: "fixtures/sample-mapping.json" };
    }
  }

  return {
    config: buildFallbackMapping(parsed),
    source: "fallback-rules",
  };
}

export async function runGenerate(options: GenerateOptions = {}) {
  const projectRoot = options.projectRoot ?? process.cwd();
  const startMs = Date.now();

  const { parsed, usedFixture } = loadParsedInput(options);

  if (options.writeLightweightTree !== false) {
    const tmpDir = path.join(projectRoot, "tmp");
    mkdirSync(tmpDir, { recursive: true });
    const lightweight = buildLightweightTree(parsed, 3);
    writeFileSync(
      path.join(tmpDir, "canvas-tree.json"),
      JSON.stringify(lightweight, null, 2) + "\n",
      "utf8",
    );
  }

  const { config, source: mappingSource } = loadMappingConfig(
    projectRoot,
    parsed,
    usedFixture,
    options.mappingPath,
  );

  cleanOldPageTemplates(path.join(projectRoot, "src"));
  const summary = generateSiteFromParsedFig(parsed, config, projectRoot);

  const elapsed = Date.now() - startMs;
  console.log(
    `[generate] Done in ${elapsed}ms (mapping: ${mappingSource}) -> ${summary.pagesGenerated.length} pages, ${summary.includesGenerated.length} includes, ${summary.cssFilesGenerated.length} css files`,
  );
  return { parsed, config, summary, usedFixture };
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

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  runGenerate(parseCliArgs(process.argv.slice(2))).catch((err) => {
    console.error("[generate] Error:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
