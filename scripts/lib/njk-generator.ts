import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CssCollector, RESET_CSS, type ParentLayoutMode } from "./css-generator.js";
import { validateTwigCompatibleNjk } from "./twig-validator.js";
import type {
  FigMappingConfig,
  LoopMapping,
  NormalizedNode,
  PageMapping,
  ParsedFigDocument,
  SemanticTag,
} from "./types.js";

const SKIP_EMPTY_LEAF_TYPES = new Set(["SLICE"]);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\{\{/g, "&#123;&#123;")
    .replace(/\}\}/g, "&#125;&#125;")
    .replace(/\{%/g, "&#123;%")
    .replace(/%\}/g, "%&#125;");
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, " ");
}

function sanitizeIncludePath(file: string): string {
  return file.replace(/^_includes\//, "").replace(/^\/+/, "");
}

function sanitizeIdentifier(value: string, fallback: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(\d)/, "_$1");
  return cleaned || fallback;
}

function inferSemanticTag(
  node: NormalizedNode,
  config: FigMappingConfig,
  ctx?: { insideHeader?: boolean; insideFooter?: boolean; insideInteractive?: boolean },
): SemanticTag {
  const mapped = config.semanticTags?.[node.id];
  if (mapped) {
    if (ctx?.insideInteractive && (mapped === "button" || mapped === "a")) {
      return node.type === "TEXT" ? "span" : "div";
    }
    return mapped;
  }

  if (config.links?.[node.id]) {
    return ctx?.insideInteractive ? (node.type === "TEXT" ? "span" : "div") : "a";
  }

  if (node.type === "TEXT") {
    const fs = node.textStyle?.fontSize ?? 16;
    if (fs >= 36) return "h1";
    if (fs >= 28) return "h2";
    if (fs >= 22) return "h3";
    return "p";
  }

  const name = node.name;
  const lower = name.toLowerCase();
  if (/(?:^|[^a-z0-9])(header|hdr)(?:$|[^a-z0-9])/i.test(name) || name.includes("ヘッダー")) {
    return ctx?.insideHeader ? "div" : "header";
  }
  if (/(?:^|[^a-z0-9])(footer|ftr)(?:$|[^a-z0-9])/i.test(name) || name.includes("フッター")) {
    return ctx?.insideFooter ? "div" : "footer";
  }
  if (lower.includes("nav") || lower.includes("menu") || name.includes("ナビ")) return "nav";
  if (lower.includes("main") || name.includes("メイン")) return "main";
  if (lower.includes("section") || /(?:^|[^a-z0-9])sec(?:$|[^a-z0-9])/i.test(name) || name.includes("セクション")) {
    return "section";
  }
  if (lower.includes("article") || lower.includes("card")) return "article";
  if (lower.includes("btn") || lower.includes("button") || name.includes("ボタン")) {
    return ctx?.insideInteractive ? "div" : "button";
  }

  return "div";
}

function getLayoutModeForChildren(node: NormalizedNode): ParentLayoutMode {
  if (node.autoLayout) {
    return node.autoLayout.mode === "HORIZONTAL" ? "auto-h" : "auto-v";
  }
  return "freeform";
}

function isRenderableNode(node: NormalizedNode): boolean {
  if (!node.visible) return false;
  if (SKIP_EMPTY_LEAF_TYPES.has(node.type)) return false;
  if (node.type === "TEXT") {
    return Boolean(node.text && node.text.trim().length > 0);
  }
  if (node.image) return true;
  if (node.svgPaths && node.svgPaths.length > 0) return true;
  if (node.children.length === 0 && !node.backgroundColor && !node.backgroundGradient && !node.borderColor) {
    return false;
  }
  return true;
}

function findFirstText(node: NormalizedNode): string {
  if (node.type === "TEXT" && node.text?.trim()) {
    return node.text.trim();
  }
  for (const child of node.children) {
    const found = findFirstText(child);
    if (found) return found;
  }
  return "";
}

function findFirstImage(node: NormalizedNode): string {
  if (node.image) {
    return `/assets/images/${node.image.filename}`;
  }
  for (const child of node.children) {
    const found = findFirstImage(child);
    if (found) return found;
  }
  return "";
}

function findNodeInSubtree(root: NormalizedNode, targetId: string): NormalizedNode | null {
  if (root.id === targetId) return root;
  for (const child of root.children) {
    const found = findNodeInSubtree(child, targetId);
    if (found) return found;
  }
  return null;
}

function buildRelativePathIndex(templateRoot: NormalizedNode, targetNodeId: string): number[] | null {
  if (templateRoot.id === targetNodeId) return [];
  for (let i = 0; i < templateRoot.children.length; i++) {
    const sub = buildRelativePathIndex(templateRoot.children[i], targetNodeId);
    if (sub) return [i, ...sub];
  }
  return null;
}

function resolveByRelativePath(root: NormalizedNode, relPath: number[]): NormalizedNode | null {
  let curr: NormalizedNode | undefined = root;
  for (const idx of relPath) {
    curr = curr?.children[idx];
    if (!curr) return null;
  }
  return curr ?? null;
}

interface RenderContext {
  config: FigMappingConfig;
  css: CssCollector;
  ignoreIds: Set<string>;
  replaceByNodeId: Map<string, string>;
  replaceBySymbolId: Map<string, string>;
  loopsByNodeId: Map<string, LoopMapping>;
  figData: Record<string, Array<Record<string, string>>>;
  usedFonts: Set<string>;
  activeLoopBindings?: Map<string, { expr: string; type: "text" | "image" | "href" }>;
  insideIncludeId?: string;
  insideHeader?: boolean;
  insideFooter?: boolean;
  insideInteractive?: boolean;
  includeRootOverride?: {
    tag: SemanticTag;
    extraClasses: string[];
    role?: string;
  };
}

const SYSTEM_FONT_FAMILIES = new Set([
  "arial",
  "helvetica",
  "helvetica neue",
  "times new roman",
  "georgia",
  "verdana",
  "system-ui",
  "sans-serif",
  "serif",
  "monospace",
  "hiragino sans",
  "hiragino kaku gothic pron",
  "yu gothic",
  "meiryo",
]);

function buildGoogleFontsUrl(fonts: Set<string>): string | null {
  const families = [...fonts]
    .map((f) => f.trim())
    .filter((f) => f.length > 0 && !SYSTEM_FONT_FAMILIES.has(f.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, "en"));

  if (families.length === 0) return null;
  const params = families
    .map((f) => `family=${encodeURIComponent(f).replace(/%20/g, "+")}:wght@300;400;500;600;700`)
    .join("&");
  return `https://fonts.googleapis.com/css2?${params}&display=swap`;
}

function renderSvgNode(node: NormalizedNode, className: string, indent: string): string {
  const paths = node.svgPaths ?? [];
  const vbW = Math.max(node.svgViewBox?.w ?? node.width, 1);
  const maxStroke = paths.reduce((m, p) => Math.max(m, p.strokeWidth ?? 0), 0);
  const vbH = Math.max(node.svgViewBox?.h ?? node.height, maxStroke || 1);

  const pathLines = paths.map((p) => {
    const attrs: string[] = [`d="${escapeAttr(p.d)}"`];
    if (p.fill) attrs.push(`fill="${escapeAttr(p.fill)}"`);
    if (p.fillRule && p.fillRule !== "nonzero") attrs.push(`fill-rule="${p.fillRule}"`);
    if (p.stroke) attrs.push(`stroke="${escapeAttr(p.stroke)}"`);
    if (p.strokeWidth) attrs.push(`stroke-width="${p.strokeWidth}"`);
    if (p.strokeLinecap) attrs.push(`stroke-linecap="${escapeAttr(p.strokeLinecap)}"`);
    if (p.strokeLinejoin) attrs.push(`stroke-linejoin="${escapeAttr(p.strokeLinejoin)}"`);
    if (p.vectorEffect) attrs.push(`vector-effect="${p.vectorEffect}"`);
    return `${indent}  <path ${attrs.join(" ")} />`;
  });

  return [
    `${indent}<svg class="fig-svg ${className}" viewBox="0 0 ${vbW} ${vbH}" fill="none" aria-hidden="true" data-fig-id="${escapeAttr(node.id)}">`,
    ...pathLines,
    `${indent}</svg>`,
  ].join("\n");
}

function renderNode(
  node: NormalizedNode,
  ctx: RenderContext,
  indent: string,
  parentMode: ParentLayoutMode,
  isRoot = false,
  parentBorderOffset?: { top: number; left: number },
): string {
  if (ctx.ignoreIds.has(node.id)) {
    return "";
  }

  // Replace with {% include "..." %} if mapped by nodeId or symbolId
  if (!isRoot) {
    const mappedInclude =
      ctx.replaceByNodeId.get(node.id) ??
      (node.symbolId ? ctx.replaceBySymbolId.get(node.symbolId) : undefined);

    if (mappedInclude && ctx.insideIncludeId !== mappedInclude) {
      const cleanInc = sanitizeIncludePath(mappedInclude);
      if (parentMode === "freeform" || node.layoutPositioning === "ABSOLUTE") {
        const slotClass = ctx.css.addSlotRule(node, parentMode);
        return [
          `${indent}<div class="${slotClass}" data-fig-slot="${escapeAttr(node.id)}">`,
          `${indent}  {% include "${cleanInc}" %}`,
          `${indent}</div>`,
        ].join("\n");
      }
      return `${indent}{% include "${cleanInc}" %}`;
    }
  }

  // Loop container handling
  const loopCfg = ctx.loopsByNodeId.get(node.id);
  if (loopCfg) {
    return renderLoopNode(node, loopCfg, ctx, indent, parentMode);
  }

  if (!isRenderableNode(node) && !isRoot) {
    return "";
  }

  const hasAbsoluteChildren =
    Boolean(node.autoLayout) && node.children.some((c) => c.layoutPositioning === "ABSOLUTE");

  const className = ctx.css.addNodeRule(node, {
    isPageRoot: isRoot && !ctx.insideIncludeId,
    isIncludeRoot: isRoot && Boolean(ctx.insideIncludeId),
    parentMode,
    hasAbsoluteChildren,
    parentBorderOffset,
  });

  const loopBinding = ctx.activeLoopBindings?.get(node.id);

  // Vector / SVG leaf node
  if (node.svgPaths && node.svgPaths.length > 0 && node.children.length === 0) {
    return renderSvgNode(node, className, indent);
  }

  // Image (or Video poster) leaf node
  if (node.image && node.children.length === 0) {
    const imgClass = node.image.scaleMode === "FIT" ? "fig-img fig-img--contain" : "fig-img";
    const srcExpr =
      loopBinding && loopBinding.type === "image"
        ? `{{ ${loopBinding.expr} }}`
        : `/assets/images/${node.image.filename}`;
    const altText = escapeAttr(node.name);
    return [
      `${indent}<figure class="${className}" data-fig-id="${escapeAttr(node.id)}">`,
      `${indent}  <img class="${imgClass}" src="${srcExpr}" alt="${altText}" loading="lazy">`,
      `${indent}</figure>`,
    ].join("\n");
  }

  // Text node
  if (node.type === "TEXT") {
    if (node.textStyle?.fontFamily) {
      ctx.usedFonts.add(node.textStyle.fontFamily);
    }
    const tag = inferSemanticTag(node, ctx.config, ctx);
    const variableExpr = ctx.config.variables?.[node.id];
    let innerHtml: string;
    if (loopBinding && loopBinding.type === "text") {
      innerHtml = `{{ ${loopBinding.expr} }}`;
    } else if (variableExpr && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(variableExpr)) {
      innerHtml = `{{ ${variableExpr} }}`;
    } else {
      innerHtml = escapeHtml(node.text ?? "").replace(/\r?\n|\u2028|\u2029/g, "<br>");
    }

    const href = ctx.config.links?.[node.id];
    const listType = node.textStyle?.listType;
    if (
      listType &&
      !(loopBinding && loopBinding.type === "text") &&
      !(variableExpr && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(variableExpr)) &&
      tag !== "a" &&
      tag !== "button"
    ) {
      const listTag = listType === "ORDERED_LIST" ? "ol" : "ul";
      const listClass =
        listType === "ORDERED_LIST"
          ? `fig-text-list fig-text-list--ordered ${className}`
          : `fig-text-list ${className}`;
      const items = (node.text ?? "")
        .split(/\r?\n|\u2028|\u2029/)
        .map((line) => `${indent}  <li>${escapeHtml(line)}</li>`);
      return [
        `${indent}<${listTag} class="${listClass}" data-fig-id="${escapeAttr(node.id)}">`,
        ...items,
        `${indent}</${listTag}>`,
      ].join("\n");
    }
    if (tag === "a") {
      return `${indent}<a class="${className}" href="${escapeAttr(href ?? "#")}" data-fig-id="${escapeAttr(node.id)}">${innerHtml}</a>`;
    }
    if (tag === "button") {
      return `${indent}<button type="button" class="${className}" data-fig-id="${escapeAttr(node.id)}">${innerHtml}</button>`;
    }
    return `${indent}<${tag} class="${className}" data-fig-id="${escapeAttr(node.id)}">${innerHtml}</${tag}>`;
  }

  // Container node
  const includeOverride = isRoot ? ctx.includeRootOverride : undefined;
  const tag: SemanticTag = includeOverride
    ? includeOverride.tag
    : isRoot
      ? "div"
      : inferSemanticTag(node, ctx.config, ctx);
  const fullClass = includeOverride
    ? [...includeOverride.extraClasses, className].join(" ")
    : className;
  const attrs: string[] = [`class="${fullClass}"`];
  const roleAttr =
    includeOverride?.role ??
    (tag === "header" && !ctx.insideHeader
      ? "banner"
      : tag === "footer" && !ctx.insideFooter
        ? "contentinfo"
        : undefined);
  if (roleAttr) {
    attrs.push(`role="${escapeAttr(roleAttr)}"`);
  }
  attrs.push(`data-fig-id="${escapeAttr(node.id)}"`);
  if (tag === "a") {
    attrs.push(`href="${escapeAttr(ctx.config.links?.[node.id] ?? "#")}"`);
  } else if (tag === "button") {
    attrs.push('type="button"');
  }

  const renderedChildren: string[] = [];

  if (node.maskClip && node.maskClip.paths.length > 0) {
    const clipId = `fig-clip-${node.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
    const mat = node.maskClip.matrix.join(" ");
    const clipPaths = node.maskClip.paths
      .map((d) => `${indent}      <path d="${escapeAttr(d)}" transform="matrix(${mat})" />`)
      .join("\n");
    renderedChildren.push(
      [
        `${indent}  <svg class="fig-clip-def" width="0" height="0" aria-hidden="true">`,
        `${indent}    <defs><clipPath id="${clipId}">`,
        clipPaths,
        `${indent}    </clipPath></defs>`,
        `${indent}  </svg>`,
      ].join("\n"),
    );
  }

  if (node.image) {
    const imgClass = node.image.scaleMode === "FIT" ? "fig-img fig-img--contain" : "fig-img";
    const srcExpr =
      loopBinding && loopBinding.type === "image"
        ? `{{ ${loopBinding.expr} }}`
        : `/assets/images/${node.image.filename}`;
    renderedChildren.push(
      `${indent}  <img class="${imgClass}" src="${srcExpr}" alt="${escapeAttr(node.name)}" loading="lazy">`,
    );
  }

  // Preserve Figma's natural layer order (parentIndex.position) for accurate stacking & layout
  const childParentMode = getLayoutModeForChildren(node);
  const entersInteractive = tag === "button" || tag === "a";
  const childCtx: RenderContext =
    ctx.includeRootOverride || tag === "header" || tag === "footer" || entersInteractive
      ? {
          ...ctx,
          includeRootOverride: undefined,
          insideHeader: ctx.insideHeader || tag === "header",
          insideFooter: ctx.insideFooter || tag === "footer",
          insideInteractive: ctx.insideInteractive || entersInteractive,
        }
      : ctx;
  const ownBorderOffset = node.borderColor
    ? {
        top: node.borderSides ? node.borderSides.top : (node.borderWidth ?? 0),
        left: node.borderSides ? node.borderSides.left : (node.borderWidth ?? 0),
      }
    : undefined;
  for (const child of node.children) {
    const rendered = renderNode(child, childCtx, `${indent}  `, childParentMode, false, ownBorderOffset);
    if (rendered) {
      renderedChildren.push(rendered);
    }
  }

  if (renderedChildren.length === 0) {
    if (!isRoot && !node.backgroundColor && !node.backgroundGradient && !node.borderColor) {
      return "";
    }
    return `${indent}<${tag} ${attrs.join(" ")}></${tag}>`;
  }

  return [
    `${indent}<${tag} ${attrs.join(" ")}>`,
    ...renderedChildren,
    `${indent}</${tag}>`,
  ].join("\n");
}

function renderLoopNode(
  container: NormalizedNode,
  loopCfg: LoopMapping,
  ctx: RenderContext,
  indent: string,
  parentMode: ParentLayoutMode,
): string {
  const collectionKey = sanitizeIdentifier(loopCfg.collection, "items");
  const itemVar = sanitizeIdentifier(loopCfg.itemVar ?? "item", "item");
  const containerClass = ctx.css.addNodeRule(container, { parentMode });
  const containerTag = loopCfg.tag ?? "ul";
  const itemTag = loopCfg.itemTag ?? "li";

  const items = container.children.filter((c) => !ctx.ignoreIds.has(c.id));
  if (items.length === 0) {
    return `${indent}<${containerTag} class="${containerClass}" data-fig-id="${escapeAttr(container.id)}"></${containerTag}>`;
  }

  const templateNode =
    (loopCfg.itemTemplateNodeId ? findNodeInSubtree(container, loopCfg.itemTemplateNodeId) : null) ?? items[0];

  const fieldSpecs = loopCfg.fields ?? [];
  const relativeFieldPaths = fieldSpecs.map((spec) => ({
    spec,
    relPath: buildRelativePathIndex(templateNode, spec.nodeId),
  }));

  const extractedRecords: Array<Record<string, string>> = items.map((itemNode, idx) => {
    const rec: Record<string, string> = {};
    if (fieldSpecs.length > 0) {
      for (const { spec, relPath } of relativeFieldPaths) {
        const fieldKey = sanitizeIdentifier(spec.field, "value");
        const matched = relPath ? resolveByRelativePath(itemNode, relPath) : null;
        if (spec.type === "image") {
          rec[fieldKey] = matched?.image ? `/assets/images/${matched.image.filename}` : findFirstImage(itemNode);
        } else if (spec.type === "href") {
          rec[fieldKey] = "#";
        } else {
          rec[fieldKey] = matched?.text?.trim() || findFirstText(itemNode) || `${itemNode.name} ${idx + 1}`;
        }
      }
    } else {
      rec.title = findFirstText(itemNode) || itemNode.name;
      const img = findFirstImage(itemNode);
      if (img) rec.image = img;
    }
    return rec;
  });

  ctx.figData[collectionKey] = extractedRecords;

  const loopBindings = new Map<string, { expr: string; type: "text" | "image" | "href" }>();
  for (const spec of fieldSpecs) {
    const fieldKey = sanitizeIdentifier(spec.field, "value");
    loopBindings.set(spec.nodeId, {
      expr: `${itemVar}.${fieldKey}`,
      type: spec.type ?? "text",
    });
  }

  const loopCtx: RenderContext = {
    ...ctx,
    loopsByNodeId: new Map([...ctx.loopsByNodeId].filter(([k]) => k !== container.id)),
    activeLoopBindings: loopBindings,
  };

  const containerChildMode = getLayoutModeForChildren(container);
  const itemClass = ctx.css.addNodeRule(templateNode, { parentMode: containerChildMode });
  const itemChildMode = getLayoutModeForChildren(templateNode);
  const renderedTemplateChildren: string[] = [];

  if (fieldSpecs.length > 0) {
    for (const child of templateNode.children) {
      const html = renderNode(child, loopCtx, `${indent}      `, itemChildMode, false);
      if (html) renderedTemplateChildren.push(html);
    }
  } else {
    renderedTemplateChildren.push(
      `${indent}      {% if ${itemVar}.image %}`,
      `${indent}      <img class="fig-img" src="{{ ${itemVar}.image }}" alt="{{ ${itemVar}.title }}" loading="lazy">`,
      `${indent}      {% endif %}`,
      `${indent}      <p>{{ ${itemVar}.title }}</p>`,
    );
  }

  return [
    `${indent}{# Loop generated from Figma node ${container.id} (${container.name}) #}`,
    `${indent}{% if figData.${collectionKey} %}`,
    `${indent}<${containerTag} class="${containerClass}" data-fig-id="${escapeAttr(container.id)}">`,
    `${indent}  {% for ${itemVar} in figData.${collectionKey} %}`,
    `${indent}  <${itemTag} class="${itemClass}">`,
    ...renderedTemplateChildren,
    `${indent}  </${itemTag}>`,
    `${indent}  {% endfor %}`,
    `${indent}</${containerTag}>`,
    `${indent}{% endif %}`,
  ].join("\n");
}

function buildBaseLayout(
  config: FigMappingConfig,
  pages: PageMapping[],
  googleFontsUrl: string | null,
): string {
  const lang = config.site.lang ?? "ja";
  const pcPages = pages.filter((p) => !p.slug.startsWith("sp/"));
  const spPages = pages.filter((p) => p.slug.startsWith("sp/"));

  const toNavLink = (p: PageMapping) => {
    const href = p.slug === "index" ? "/" : `/${p.slug}/`;
    return `      <a href="${href}">${escapeHtml(p.title)}</a>`;
  };

  const navItems: string[] = pcPages.map(toNavLink);
  if (spPages.length > 0) {
    if (pcPages.length > 0) {
      navItems.push(`      <span class="fig-site-nav__sep" aria-hidden="true">|</span>`);
    }
    navItems.push(`      <span class="fig-site-nav__label">SP</span>`);
    navItems.push(...spPages.map(toNavLink));
  }

  const fontLinks = googleFontsUrl
    ? [
        `  <link rel="preconnect" href="https://fonts.googleapis.com">`,
        `  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`,
        `  <link rel="stylesheet" href="${escapeAttr(googleFontsUrl)}">`,
      ]
    : [];

  return [
    `{# Base layout (Nunjucks / Twig common syntax only) #}`,
    `<!DOCTYPE html>`,
    `<html lang="${escapeAttr(lang)}">`,
    `<head>`,
    `  <meta charset="UTF-8">`,
    `  <meta name="viewport" content="width=device-width, initial-scale=1.0">`,
    `  <title>{% block title %}{{ site.title }}{% endblock %}</title>`,
    ...fontLinks,
    `  <link rel="stylesheet" href="/assets/css/reset.css">`,
    `  <link rel="stylesheet" href="/assets/css/generated.css">`,
    `  {% block head %}{% endblock %}`,
    `</head>`,
    `<body>`,
    `  {% if site.showPreviewNav %}`,
    `  <nav class="fig-site-nav" aria-label="Preview Pages">`,
    ...navItems,
    `  </nav>`,
    `  {% endif %}`,
    `  {% block content %}{% endblock %}`,
    `  {% block scripts %}{% endblock %}`,
    `</body>`,
    `</html>`,
    ``,
  ].join("\n");
}

export interface GenerateOutputSummary {
  pagesGenerated: string[];
  includesGenerated: string[];
  cssFilesGenerated: string[];
  dataFilesGenerated: string[];
}

export function generateSiteFromParsedFig(
  doc: ParsedFigDocument,
  config: FigMappingConfig,
  projectRoot: string,
): GenerateOutputSummary {
  const srcDir = path.join(projectRoot, "src");
  const includesDir = path.join(srcDir, "_includes");
  const dataDir = path.join(srcDir, "_data");
  const cssDir = path.join(srcDir, "assets", "css");

  rmSync(includesDir, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(cssDir, { recursive: true, force: true });

  mkdirSync(includesDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(cssDir, { recursive: true });

  const css = new CssCollector();
  const figData: Record<string, Array<Record<string, string>>> = {};
  const usedFonts = new Set<string>();
  const generatedNjkFiles: Array<{ relPath: string; content: string }> = [];

  const replaceBySymbolId = new Map<string, string>();
  const globalReplaceByNodeId = new Map<string, string>();
  for (const inc of config.includes) {
    const cleanFile = sanitizeIncludePath(inc.file || `${inc.name}.njk`);
    globalReplaceByNodeId.set(inc.nodeId, cleanFile);
    if (inc.matchBySymbolId) {
      replaceBySymbolId.set(inc.matchBySymbolId, cleanFile);
    }
  }

  const baseLayoutName = sanitizeIncludePath(config.site.baseLayout || "base.njk");

  // 1. Shared includes (src/_includes/*.njk)
  const includesGenerated: string[] = [path.join("src", "_includes", baseLayoutName)];
  for (const inc of config.includes) {
    const node = doc.nodeIndex[inc.nodeId];
    if (!node) {
      console.warn(`[generate] Include nodeId "${inc.nodeId}" (${inc.name}) not found in .fig; skipping.`);
      continue;
    }
    const cleanFile = sanitizeIncludePath(inc.file || `${inc.name}.njk`);
    const wrapperTag: SemanticTag = inc.tag ?? inferSemanticTag(node, config);
    const resolvedRole =
      inc.role ??
      (wrapperTag === "header" ? "banner" : wrapperTag === "footer" ? "contentinfo" : undefined);
    const incCtx: RenderContext = {
      config,
      css,
      ignoreIds: new Set(inc.ignoreNodeIds ?? []),
      replaceByNodeId: new Map(),
      replaceBySymbolId,
      loopsByNodeId: new Map(),
      figData,
      usedFonts,
      insideIncludeId: cleanFile,
      includeRootOverride: {
        tag: wrapperTag,
        extraClasses: ["fig-include", `fig-include--${sanitizeIdentifier(inc.name, "part")}`],
        role: resolvedRole,
      },
    };

    const renderedInclude = renderNode(node, incCtx, "", "root", true);
    const content = [
      `{# Shared partial: ${inc.name} (source node: ${inc.nodeId}) #}`,
      renderedInclude,
      ``,
    ].join("\n");

    generatedNjkFiles.push({
      relPath: path.join("_includes", cleanFile),
      content,
    });
    includesGenerated.push(path.join("src", "_includes", cleanFile));
  }

  // 2. Pages (src/*.njk)
  const pagesGenerated: string[] = [];
  for (const page of config.pages) {
    const node = doc.nodeIndex[page.nodeId];
    if (!node) {
      console.warn(`[generate] Page nodeId "${page.nodeId}" (${page.slug}) not found in .fig; skipping.`);
      continue;
    }

    const pageReplaceByNode = new Map<string, string>(globalReplaceByNodeId);
    for (const rep of page.replaceNodes ?? []) {
      pageReplaceByNode.set(rep.nodeId, sanitizeIncludePath(rep.include));
    }

    const loopsByNodeId = new Map<string, LoopMapping>();
    for (const lp of page.loops ?? []) {
      loopsByNodeId.set(lp.nodeId, lp);
    }

    const pageCtx: RenderContext = {
      config,
      css,
      ignoreIds: new Set(page.ignoreNodeIds ?? []),
      replaceByNodeId: pageReplaceByNode,
      replaceBySymbolId,
      loopsByNodeId,
      figData,
      usedFonts,
    };

    const bodyHtml = renderNode(node, pageCtx, "  ", "root", true);
    const layoutName = sanitizeIncludePath(page.layout || baseLayoutName);
    const outRel = (page.outputFile || `${page.slug}.njk`).replace(/^\/+/, "");

    const content = [
      `{# Page: ${page.title} (source node: ${page.nodeId}) #}`,
      `{% extends "${layoutName}" %}`,
      ``,
      `{% block title %}${escapeHtml(page.title)} | {{ site.title }}{% endblock %}`,
      ``,
      `{% block content %}`,
      bodyHtml,
      `{% endblock %}`,
      ``,
    ].join("\n");

    generatedNjkFiles.push({
      relPath: outRel,
      content,
    });
    pagesGenerated.push(path.join("src", outRel));
  }

  // 3. Base layout (built after collecting used fonts across includes and pages)
  const baseLayoutContent = buildBaseLayout(config, config.pages, buildGoogleFontsUrl(usedFonts));
  generatedNjkFiles.unshift({
    relPath: path.join("_includes", baseLayoutName),
    content: baseLayoutContent,
  });

  // Validate all generated Nunjucks templates for strict Twig compatibility before writing
  const allErrors = generatedNjkFiles.flatMap((f) => validateTwigCompatibleNjk(f.relPath, f.content));
  if (allErrors.length > 0) {
    const summary = allErrors
      .map((e) => `  - ${e.file}:${e.line} ${e.message} -> ${e.snippet}`)
      .join("\n");
    throw new Error(`Twig compatibility validation failed:\n${summary}`);
  }

  for (const f of generatedNjkFiles) {
    const dest = path.join(srcDir, f.relPath);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, f.content, "utf8");
  }

  // 4. CSS files
  const resetCssPath = path.join(cssDir, "reset.css");
  const generatedCssPath = path.join(cssDir, "generated.css");
  writeFileSync(resetCssPath, RESET_CSS, "utf8");
  writeFileSync(generatedCssPath, css.toCss(), "utf8");

  // 5. Eleventy global data files (src/_data/)
  const siteDataPath = path.join(dataDir, "site.json");
  writeFileSync(
    siteDataPath,
    JSON.stringify(
      {
        title: config.site.title,
        lang: config.site.lang ?? "ja",
        description: config.site.description ?? "",
        showPreviewNav: config.pages.length > 1,
        pages: config.pages.map((p) => ({
          id: p.id,
          slug: p.slug,
          title: p.title,
          url: p.slug === "index" ? "/" : `/${p.slug}/`,
        })),
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  const figDataPath = path.join(dataDir, "figData.json");
  writeFileSync(figDataPath, JSON.stringify(figData, null, 2) + "\n", "utf8");

  return {
    pagesGenerated,
    includesGenerated,
    cssFilesGenerated: ["src/assets/css/reset.css", "src/assets/css/generated.css"],
    dataFilesGenerated: ["src/_data/site.json", "src/_data/figData.json"],
  };
}
