import path from "node:path";
import type {
  FigMappingConfig,
  IncludeMapping,
  NormalizedCanvas,
  NormalizedNode,
  PageMapping,
  ParsedFigDocument,
} from "./types.js";

const IGNORED_CANVAS_PATTERNS = [
  /^internal only canvas$/i,
  /^thum?b?nail$/i,
  /^components?$/i,
  /^symbols?$/i,
  /^assets?$/i,
  /^style\s*guide$/i,
  /参考/,
  /\bold\b/i,
  /アーカイブ|archive/i,
];

const PREFERRED_CANVAS_PATTERNS = [/^design$/i, /\bdesign\b/i, /\bpages?\b/i, /^site$/i];

function isIgnoredCanvas(name: string): boolean {
  const trimmed = name.trim();
  return IGNORED_CANVAS_PATTERNS.some((re) => re.test(trimmed));
}

const NON_PAGE_FRAME_PATTERNS = [
  /^(incl|btn|icon|label|acc|modal|popup|dialog|tooltip|badge|chip|tag)[-_]/i,
  /^frame\s+\d+$/i,
  /ローディング|loading/i,
];

function isPageCandidateFrame(node: NormalizedNode): boolean {
  if (node.type !== "FRAME") return false;
  if (node.width < 320 || node.height < 400 || node.width > 2600) return false;
  if (NON_PAGE_FRAME_PATTERNS.some((re) => re.test(node.name.trim()))) return false;
  return true;
}

function collectCandidatePageFrames(canvas: NormalizedCanvas): NormalizedNode[] {
  const candidates: NormalizedNode[] = [];
  for (const child of canvas.children) {
    if (isPageCandidateFrame(child)) {
      candidates.push(child);
    } else if (child.type === "SECTION") {
      for (const grand of child.children) {
        if (isPageCandidateFrame(grand)) {
          candidates.push(grand);
        }
      }
    }
  }
  return candidates;
}

function selectTargetCanvas(doc: ParsedFigDocument): NormalizedCanvas | null {
  if (doc.canvases.length === 0) return null;

  const scored = doc.canvases.map((canvas) => {
    const frames = collectCandidatePageFrames(canvas);
    const trimmed = canvas.name.trim();
    let score = frames.length;
    if (isIgnoredCanvas(trimmed)) {
      score -= 1000;
    }
    if (PREFERRED_CANVAS_PATTERNS.some((re) => re.test(trimmed))) {
      score += 500;
    }
    if (/\bwf\b/i.test(trimmed)) {
      score -= 50;
    }
    return { canvas, frames, score };
  });

  scored.sort((a, b) => b.score - a.score || a.canvas.id.localeCompare(b.canvas.id));
  return scored[0]?.canvas ?? doc.canvases[0];
}

function slugifyName(rawName: string, index: number): string {
  const lowered = rawName.trim().toLowerCase();
  if (/(^|[_\-\s(（])(index|home|top|ホーム|トップ)($|[_\-\s)）])/.test(lowered)) {
    return "index";
  }

  // Extract parenthesized English hint if present, e.g. "3_知る（Concept）" -> "concept"
  const parenMatch = rawName.match(/[（(]([A-Za-z0-9][A-Za-z0-9\s\-_]*)[)）]/);
  const candidate = parenMatch ? parenMatch[1] : rawName;

  const ascii = candidate
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (ascii.length >= 2 && !/^\d+$/.test(ascii)) {
    return ascii;
  }
  return `page-${index + 1}`;
}

function detectSharedIncludes(pages: NormalizedNode[]): IncludeMapping[] {
  const includes: IncludeMapping[] = [];
  let foundHeader = false;
  let foundFooter = false;

  // Scan top-level direct children of candidate pages for header/footer frames or instances
  for (const page of pages) {
    for (const child of page.children) {
      const n = child.name.toLowerCase();
      if (!foundHeader && (n.includes("header") || /\bhdr\b/.test(n) || n.includes("ヘッダー"))) {
        if (child.width >= 300) {
          includes.push({
            id: "header",
            name: "header",
            file: "header.njk",
            nodeId: child.id,
            tag: "header",
            role: "banner",
            matchBySymbolId: child.symbolId,
          });
          foundHeader = true;
        }
      }
      if (!foundFooter && (n.includes("footer") || /\bftr\b/.test(n) || n.includes("フッター"))) {
        if (child.width >= 300) {
          includes.push({
            id: "footer",
            name: "footer",
            file: "footer.njk",
            nodeId: child.id,
            tag: "footer",
            role: "contentinfo",
            matchBySymbolId: child.symbolId,
          });
          foundFooter = true;
        }
      }
    }
    if (foundHeader && foundFooter) break;
  }

  return includes;
}

export function buildFallbackMapping(doc: ParsedFigDocument): FigMappingConfig {
  const siteTitle = path.basename(doc.sourceFile, path.extname(doc.sourceFile)) || "Figma Site";
  const targetCanvas = selectTargetCanvas(doc);

  let pageNodes: NormalizedNode[] = [];
  if (targetCanvas) {
    pageNodes = collectCandidatePageFrames(targetCanvas);
    if (pageNodes.length === 0) {
      pageNodes = targetCanvas.children.filter((c) => c.type === "FRAME").slice(0, 10);
    }
  }

  // Keep fallback deterministic and bounded for very large canvases
  pageNodes = [...pageNodes]
    .sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
    .slice(0, 20);

  const usedSlugs = new Set<string>();
  const pages: PageMapping[] = pageNodes.map((node, idx) => {
    let slug = slugifyName(node.name, idx);
    if (usedSlugs.has(slug)) {
      let suffix = 2;
      while (usedSlugs.has(`${slug}-${suffix}`)) {
        suffix += 1;
      }
      slug = `${slug}-${suffix}`;
    }
    usedSlugs.add(slug);

    return {
      id: slug,
      slug,
      outputFile: `${slug}.njk`,
      title: node.name,
      nodeId: node.id,
      layout: "base.njk",
    };
  });

  // Ensure an index.njk entry point exists
  if (pages.length > 0 && !pages.some((p) => p.slug === "index")) {
    pages[0].slug = "index";
    pages[0].id = "index";
    pages[0].outputFile = "index.njk";
  }

  const includes = detectSharedIncludes(pageNodes);

  return {
    version: "1.0",
    site: {
      title: siteTitle,
      lang: "ja",
      baseLayout: "base.njk",
    },
    source: targetCanvas
      ? {
          figFile: doc.sourceFile,
          canvasId: targetCanvas.id,
          canvasName: targetCanvas.name,
        }
      : undefined,
    includes,
    pages,
  };
}
