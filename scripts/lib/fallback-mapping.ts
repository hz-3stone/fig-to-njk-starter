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
  /^(incl|inc|btn|icon|label|acc|modal|popup|dialog|tooltip|badge|chip|tag|bnr|banner|card|parts?|component)[-_]/i,
  /^frame\s+\d+$/i,
  /^ogp$/i,
  /^(include|label|icon|btn)$/i,
  /ローディング|loading/i,
];

function isComponentSetFrame(node: NormalizedNode): boolean {
  if (node.type === "COMPONENT_SET" || node.type === "SYMBOL") return true;
  // Fallback for parsed JSON where Figma State Groups still have type === "FRAME"
  if (node.children.length > 0 && node.children.every((c) => c.type === "SYMBOL")) {
    return true;
  }
  return false;
}

function isPageCandidateFrame(node: NormalizedNode): boolean {
  if (node.type !== "FRAME") return false;
  if (isComponentSetFrame(node)) return false;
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

const SP_TOKEN_RE = /(?:^|[^a-z0-9])(sp|mobile)(?:$|[^a-z0-9])/i;
const SP_JA_RE = /スマホ|モバイル/;

const JA_STATE_MODIFIERS: Array<[RegExp, string]> = [
  [/テンプレ(?:ート)?/, "template"],
  [/モーダル/, "modal"],
  [/ドロワー/, "drawer"],
  [/メニュー/, "menu"],
  [/検索/, "search"],
  [/一覧/, "list"],
  [/詳細/, "detail"],
  [/確認/, "confirm"],
  [/完了/, "complete"],
  [/エラー/, "error"],
];

function isSpName(rawName: string): boolean {
  return SP_TOKEN_RE.test(rawName) || SP_JA_RE.test(rawName);
}

function toAsciiKebab(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function extractModifierTokens(remainder: string, existingTokens: Set<string>): string[] {
  const mods: string[] = [];
  const addMod = (tok: string) => {
    if (!tok || /^\d+$/.test(tok) || tok === "pc" || tok === "sp" || tok === "mobile") return;
    if (!existingTokens.has(tok) && !mods.includes(tok)) {
      mods.push(tok);
    }
  };

  for (const [re, slug] of JA_STATE_MODIFIERS) {
    if (re.test(remainder)) {
      addMod(slug);
    }
  }

  // Strip leading numeric prefixes like "01." or "08-2." before collecting ASCII modifier words
  const withoutNumbers = remainder.replace(/(?:^|\s)\d+(?:[-._]\d+)*[._\-\s]?/g, " ");
  const asciiWords = withoutNumbers
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, " ")
    .toLowerCase()
    .match(/[a-z][a-z0-9]*/g);

  if (asciiWords) {
    for (const w of asciiWords) {
      addMod(w);
    }
  }

  return mods;
}

function slugifyName(rawName: string, index: number): string {
  const trimmed = rawName.trim();
  const isSp = isSpName(trimmed);

  // Extract parenthesized English hint if present, e.g. "02.施設案内（Facility）SP" -> base "Facility"
  const parenMatch = trimmed.match(/[（(]([A-Za-z0-9][A-Za-z0-9\s\-_]*)[)）]/);
  const baseRaw = parenMatch ? parenMatch[1] : trimmed;
  const remainder = parenMatch ? trimmed.replace(parenMatch[0], " ") : "";

  const isHome =
    /(?:^|[^a-z0-9])(index|home|top)(?:$|[^a-z0-9])/i.test(baseRaw) ||
    /(?:^|[\s._\-（(])(ホーム|トップ)(?:$|[\s._\-）)])/.test(trimmed);

  let baseSlug: string;
  if (isHome) {
    baseSlug = "home";
  } else {
    const stripped = baseRaw
      .replace(/^\d+(?:[-._]\d+)*[._\-\s]+/, "")
      .replace(/(?:^|[^a-z0-9])(sp|mobile)(?:$|[^a-z0-9])/gi, " ");
    const ascii = toAsciiKebab(stripped);
    baseSlug = ascii.length >= 2 && !/^\d+$/.test(ascii) ? ascii : `page-${index + 1}`;
  }

  const existingTokens = new Set(baseSlug.split("-").filter(Boolean));
  const modifiers = extractModifierTokens(remainder, existingTokens);

  if (isHome && !isSp && modifiers.length === 0) {
    return "index";
  }

  const combined = modifiers.length > 0 ? `${baseSlug}-${modifiers.join("-")}` : baseSlug;
  return isSp ? `sp/${combined}` : combined;
}

function isHeaderNodeName(name: string): boolean {
  return /(?:^|[^a-z0-9])(header|hdr)(?:$|[^a-z0-9])/i.test(name) || name.includes("ヘッダー");
}

function isFooterNodeName(name: string): boolean {
  return /(?:^|[^a-z0-9])(footer|ftr)(?:$|[^a-z0-9])/i.test(name) || name.includes("フッター");
}

function detectSharedIncludes(pages: NormalizedNode[]): IncludeMapping[] {
  const includes: IncludeMapping[] = [];
  let foundHeader = false;
  let foundFooter = false;

  // Scan top-level direct children of candidate pages for header/footer frames or instances
  for (const page of pages) {
    for (const child of page.children) {
      if (!foundHeader && isHeaderNodeName(child.name)) {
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
      if (!foundFooter && isFooterNodeName(child.name)) {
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
      pageNodes = targetCanvas.children
        .filter((c) => c.type === "FRAME" && !isComponentSetFrame(c))
        .slice(0, 10);
    }
  }

  // Keep fallback deterministic: PC pages before SP variants, then by canvas position
  pageNodes = [...pageNodes]
    .sort((a, b) => {
      const aSp = isSpName(a.name) ? 1 : 0;
      const bSp = isSpName(b.name) ? 1 : 0;
      return aSp - bSp || a.y - b.y || a.x - b.x || a.id.localeCompare(b.id);
    })
    .slice(0, 40);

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
      id: slug.replace(/\//g, "-"),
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
