import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { runBuild } from "./build.js";
import { validateTwigCompatibleNjk } from "./lib/twig-validator.js";

function collectNjkFiles(dir: string): string[] {
  const results: string[] = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectNjkFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".njk")) {
      results.push(full);
    }
  }
  return results;
}

async function main() {
  const projectRoot = process.cwd();
  await runBuild({
    projectRoot,
    fixturePath: path.join(projectRoot, "fixtures", "sample-parsed.json"),
    mappingPath: path.join(projectRoot, "fixtures", "sample-mapping.json"),
  });

  const requiredOutputs = [
    "dist/index.html",
    "dist/about/index.html",
    "dist/assets/css/reset.css",
    "dist/assets/css/generated.css",
    "src/_includes/base.njk",
    "src/_includes/header.njk",
    "src/_includes/footer.njk",
    "src/index.njk",
    "src/about.njk",
  ];

  for (const rel of requiredOutputs) {
    const abs = path.join(projectRoot, rel);
    if (!existsSync(abs)) {
      throw new Error(`Expected output missing: ${rel}`);
    }
  }

  // Verify Twig compatibility across all generated .njk files
  const njkFiles = collectNjkFiles(path.join(projectRoot, "src"));
  for (const f of njkFiles) {
    const rel = path.relative(projectRoot, f);
    const errors = validateTwigCompatibleNjk(rel, readFileSync(f, "utf8"));
    if (errors.length > 0) {
      throw new Error(`Twig compatibility error in ${rel}: ${errors[0].message}`);
    }
  }

  // Verify rendered HTML contains expected loop items and includes
  const indexHtml = readFileSync(path.join(projectRoot, "dist", "index.html"), "utf8");
  const expectedStrings = [
    "fig-to-njk-starter Sample",
    "fig-to-njk-starter v0.1.0 を公開しました",
    "a-blog cms Twig 互換テンプレート出力に対応しました",
    "© 2026 Sample Starter",
  ];
  for (const s of expectedStrings) {
    if (!indexHtml.includes(s)) {
      throw new Error(`Expected rendered text missing in dist/index.html: "${s}"`);
    }
  }

  console.log(
    `[test:fixture] PASS — verified ${requiredOutputs.length} outputs and ${njkFiles.length} Twig-compatible .njk templates.`,
  );
}

main().catch((err) => {
  console.error("[test:fixture] FAIL:", err instanceof Error ? err.message : err);
  process.exit(1);
});
