import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  extractRenderableGradientFill,
  nodeId,
  parseFig,
  type FigColor,
  type FigDocument,
  type FigNode,
  type FigPaint,
} from "openfig-core";
import type {
  LightweightCanvasTree,
  LightweightNode,
  NormalizedAutoLayout,
  NormalizedCanvas,
  NormalizedImageRef,
  NormalizedNode,
  NormalizedShadow,
  NormalizedTextStyle,
  ParsedFigDocument,
  SymbolSummary,
} from "./types.js";

const NON_UI_TYPES = new Set(["BRUSH", "WIDGET", "CONNECTOR", "STICKY"]);
const VECTOR_PRIMITIVE_TYPES = new Set([
  "VECTOR",
  "LINE",
  "STAR",
  "REGULAR_POLYGON",
  "ELLIPSE",
  "BOOLEAN_OPERATION",
]);

export function findFigFile(projectRoot: string, explicitPath?: string): string | null {
  const envPath = process.env.FIG_FILE;
  const candidate = explicitPath || envPath;
  if (candidate) {
    const resolved = path.isAbsolute(candidate)
      ? candidate
      : path.resolve(projectRoot, candidate);
    if (existsSync(resolved)) {
      return resolved;
    }
    throw new Error(`Specified .fig file not found: ${resolved}`);
  }

  const designDir = path.join(projectRoot, "design");
  if (!existsSync(designDir)) {
    return null;
  }

  const entries = readdirSync(designDir)
    .filter((f) => f.toLowerCase().endsWith(".fig") && !f.startsWith("."))
    .sort((a, b) => a.localeCompare(b, "en"));

  if (entries.length === 0) {
    return null;
  }
  return path.join(designDir, entries[0]);
}

export function detectImageExtension(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return "gif";
  }
  const head = Buffer.from(bytes.subarray(0, 64)).toString("utf8").trimStart();
  if (head.startsWith("<svg") || head.startsWith("<?xml")) {
    return "svg";
  }
  return "bin";
}

export function extractImagesToDir(
  doc: FigDocument,
  outputDir: string,
  writeFiles = true,
): Record<string, string> {
  if (writeFiles) {
    mkdirSync(outputDir, { recursive: true });
  }
  const imageFiles: Record<string, string> = {};
  const entries = [...doc.images.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  for (const [rawKey, bytes] of entries) {
    const cleanKey = path.basename(rawKey).replace(/\.[^.]+$/, "");
    const ext = detectImageExtension(bytes);
    const filename = `${cleanKey}.${ext}`;
    imageFiles[cleanKey] = filename;

    if (writeFiles) {
      const destPath = path.join(outputDir, filename);
      let shouldWrite = true;
      if (existsSync(destPath)) {
        const st = statSync(destPath);
        if (st.size === bytes.byteLength) {
          shouldWrite = false;
        }
      }
      if (shouldWrite) {
        writeFileSync(destPath, bytes);
      }
    }
  }

  return imageFiles;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatCssColor(color: FigColor, paintOpacity = 1): string {
  const r = Math.max(0, Math.min(255, Math.round((color.r ?? 0) * 255)));
  const g = Math.max(0, Math.min(255, Math.round((color.g ?? 0) * 255)));
  const b = Math.max(0, Math.min(255, Math.round((color.b ?? 0) * 255)));
  const a = round2((color.a ?? 1) * paintOpacity);

  if (a >= 0.999) {
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function hashToHex(hash: Uint8Array | string | undefined): string | null {
  if (!hash) return null;
  if (typeof hash === "string") return hash.toLowerCase();
  return Buffer.from(hash).toString("hex");
}

function extractImageRef(
  paints: FigPaint[] | undefined,
  imageFiles: Record<string, string>,
): NormalizedImageRef | undefined {
  if (!paints) return undefined;
  for (const p of paints) {
    if (p.visible === false) continue;
    if (p.type === "IMAGE") {
      const hex = hashToHex(p.image?.hash) ?? hashToHex(p.imageThumbnail?.hash);
      if (hex && imageFiles[hex]) {
        return {
          hash: hex,
          filename: imageFiles[hex],
          scaleMode: (p as unknown as Record<string, unknown>).imageScaleMode as string | undefined,
        };
      }
    }
  }
  return undefined;
}

function extractSolidColor(paints: FigPaint[] | undefined): string | undefined {
  if (!paints) return undefined;
  for (let i = paints.length - 1; i >= 0; i--) {
    const p = paints[i];
    if (p.visible === false) continue;
    if (p.type === "SOLID" && p.color) {
      return formatCssColor(p.color, p.opacity ?? 1);
    }
  }
  return undefined;
}

function extractLinearGradient(paints: FigPaint[] | undefined): string | undefined {
  if (!paints) return undefined;
  const grad = extractRenderableGradientFill(paints);
  if (!grad || grad.type !== "linear" || !grad.stops?.length) {
    return undefined;
  }
  const stops = grad.stops
    .map((s) => `${formatCssColor(s.color, grad.opacity ?? 1)} ${round2((s.position ?? 0) * 100)}%`)
    .join(", ");
  return `linear-gradient(180deg, ${stops})`;
}

function extractBorderRadius(node: FigNode): string | undefined {
  const tl = Number(node.rectangleTopLeftCornerRadius ?? node.cornerRadius ?? 0);
  const tr = Number(node.rectangleTopRightCornerRadius ?? node.cornerRadius ?? 0);
  const br = Number(node.rectangleBottomRightCornerRadius ?? node.cornerRadius ?? 0);
  const bl = Number(node.rectangleBottomLeftCornerRadius ?? node.cornerRadius ?? 0);
  if (tl <= 0 && tr <= 0 && br <= 0 && bl <= 0) return undefined;
  if (tl === tr && tr === br && br === bl) {
    return `${round2(tl)}px`;
  }
  return `${round2(tl)}px ${round2(tr)}px ${round2(br)}px ${round2(bl)}px`;
}

function extractShadows(node: FigNode): NormalizedShadow[] | undefined {
  if (!node.effects?.length) return undefined;
  const shadows: NormalizedShadow[] = [];
  for (const eff of node.effects) {
    if (eff.visible === false) continue;
    if ((eff.type === "DROP_SHADOW" || eff.type === "INNER_SHADOW") && eff.color) {
      shadows.push({
        inset: eff.type === "INNER_SHADOW",
        x: round2(eff.offset?.x ?? 0),
        y: round2(eff.offset?.y ?? 0),
        blur: round2(eff.radius ?? 0),
        spread: round2(eff.spread ?? 0),
        color: formatCssColor(eff.color, eff.opacity ?? 1),
      });
    }
  }
  return shadows.length > 0 ? shadows : undefined;
}

function extractAutoLayout(node: FigNode): NormalizedAutoLayout | undefined {
  const mode = node.stackMode;
  if (!mode || mode === "NONE") return undefined;

  const padV = Number(node.stackVerticalPadding ?? 0);
  const padH = Number(node.stackHorizontalPadding ?? 0);
  const top = round2(Number(node.stackPaddingTop ?? padV));
  const right = round2(Number(node.stackPaddingRight ?? padH));
  const bottom = round2(Number(node.stackPaddingBottom ?? padV));
  const left = round2(Number(node.stackPaddingLeft ?? padH));

  return {
    mode,
    gap: round2(Number(node.stackSpacing ?? 0)),
    wrap: node.stackWrap === "WRAP",
    padding: { top, right, bottom, left },
    primaryAlign: node.stackPrimaryAlignItems as string | undefined,
    counterAlign: node.stackCounterAlignItems as string | undefined,
    primarySizing: node.stackPrimarySizing,
    counterSizing: node.stackCounterSizing,
  };
}

function inferFontWeight(style: string | undefined): number | undefined {
  if (!style) return undefined;
  const s = style.toLowerCase();
  if (s.includes("thin") || s.includes("hairline")) return 100;
  if (s.includes("extralight") || s.includes("ultralight")) return 200;
  if (s.includes("light")) return 300;
  if (s.includes("medium")) return 500;
  if (s.includes("semibold") || s.includes("demibold")) return 600;
  if (s.includes("extrabold") || s.includes("ultrabold")) return 800;
  if (s.includes("black") || s.includes("heavy")) return 900;
  if (s.includes("bold")) return 700;
  if (s.includes("regular") || s.includes("normal")) return 400;
  return undefined;
}

function extractTextStyle(node: FigNode): NormalizedTextStyle | undefined {
  if (node.type !== "TEXT") return undefined;
  const style: NormalizedTextStyle = {};

  if (node.fontName?.family) style.fontFamily = node.fontName.family;
  if (node.fontName?.style) {
    style.fontStyle = node.fontName.style;
    style.fontWeight = inferFontWeight(node.fontName.style);
  }
  if (typeof node.fontSize === "number" && node.fontSize > 0) {
    style.fontSize = round2(node.fontSize);
  }

  const lh = node.lineHeight as { value?: number; units?: string } | undefined;
  if (lh && typeof lh.value === "number" && lh.value > 0) {
    if (lh.units === "PIXELS") {
      style.lineHeight = `${round2(lh.value)}px`;
    } else if (lh.units === "PERCENT") {
      style.lineHeight = `${round2(lh.value / 100)}`;
    }
  }

  const ls = node.letterSpacing as { value?: number; units?: string } | undefined;
  if (ls && typeof ls.value === "number" && ls.value !== 0) {
    if (ls.units === "PIXELS") {
      style.letterSpacing = `${round2(ls.value)}px`;
    } else if (ls.units === "PERCENT") {
      style.letterSpacing = `${round2(ls.value / 100)}em`;
    }
  }

  if (node.textAlignHorizontal) {
    const map: Record<string, "left" | "center" | "right" | "justify"> = {
      LEFT: "left",
      CENTER: "center",
      RIGHT: "right",
      JUSTIFIED: "justify",
    };
    style.textAlign = map[node.textAlignHorizontal];
  }

  const color = extractSolidColor(node.fillPaints);
  if (color) style.color = color;

  return style;
}

function getSortedChildren(doc: FigDocument, parentId: string): FigNode[] {
  const raw = doc.childrenMap.get(parentId);
  if (!raw || raw.length === 0) return [];
  return [...raw]
    .filter((child) => child.phase !== "REMOVED" && child.visible !== false && !NON_UI_TYPES.has(child.type))
    .sort((a, b) => {
      const pa = a.parentIndex?.position ?? "";
      const pb = b.parentIndex?.position ?? "";
      if (pa !== pb) return pa < pb ? -1 : 1;
      const ida = nodeId(a) ?? "";
      const idb = nodeId(b) ?? "";
      return ida < idb ? -1 : ida > idb ? 1 : 0;
    });
}

function guidToString(guid: { sessionID: number; localID: number } | undefined): string | undefined {
  if (!guid || typeof guid.sessionID !== "number" || typeof guid.localID !== "number") {
    return undefined;
  }
  return `${guid.sessionID}:${guid.localID}`;
}

interface OverrideMap {
  textByGuid: Map<string, string>;
  visibleByGuid: Map<string, boolean>;
}

function buildOverrideMap(node: FigNode): OverrideMap {
  const textByGuid = new Map<string, string>();
  const visibleByGuid = new Map<string, boolean>();
  const overrides = node.symbolData?.symbolOverrides as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(overrides)) {
    return { textByGuid, visibleByGuid };
  }
  for (const ov of overrides) {
    const pathGuids = (ov.guidPath as { guids?: Array<{ sessionID: number; localID: number }> } | undefined)?.guids;
    const targetGuid = pathGuids && pathGuids.length > 0 ? guidToString(pathGuids[pathGuids.length - 1]) : undefined;
    if (!targetGuid) continue;

    const textData = ov.textData as { characters?: string } | undefined;
    if (textData && typeof textData.characters === "string") {
      textByGuid.set(targetGuid, textData.characters);
    }
    if (typeof ov.visible === "boolean") {
      visibleByGuid.set(targetGuid, ov.visible);
    }
  }
  return { textByGuid, visibleByGuid };
}

export interface ParseFigOptions {
  imagesOutputDir?: string;
  extractImages?: boolean;
  maxDepth?: number;
}

export function parseFigFile(figPath: string, options: ParseFigOptions = {}): ParsedFigDocument {
  const raw = new Uint8Array(readFileSync(figPath));
  const doc = parseFig(raw);

  const imageFiles = extractImagesToDir(
    doc,
    options.imagesOutputDir ?? "",
    Boolean(options.extractImages && options.imagesOutputDir),
  );

  const nodeIndex: Record<string, NormalizedNode> = {};
  const symbolUsage = new Map<string, { count: number; canvases: Set<string> }>();
  const maxDepth = options.maxDepth ?? 24;

  function normalizeNode(
    figNode: FigNode,
    canvasName: string,
    depth: number,
    visitedSymbols: Set<string>,
    overrides?: OverrideMap,
    idPrefix?: string,
  ): NormalizedNode | null {
    const rawId = nodeId(figNode);
    if (!rawId) return null;
    if (overrides?.visibleByGuid.get(rawId) === false) return null;

    const effectiveId = idPrefix ? `${idPrefix}/${rawId}` : rawId;
    const symbolId =
      figNode.type === "INSTANCE"
        ? guidToString(figNode.symbolData?.symbolID)
        : undefined;

    if (symbolId) {
      let entry = symbolUsage.get(symbolId);
      if (!entry) {
        entry = { count: 0, canvases: new Set() };
        symbolUsage.set(symbolId, entry);
      }
      entry.count += 1;
      entry.canvases.add(canvasName);
    }

    const imageRef = extractImageRef(figNode.fillPaints, imageFiles);
    const backgroundColor = figNode.type !== "TEXT" && !imageRef ? extractSolidColor(figNode.fillPaints) : undefined;
    const backgroundGradient =
      figNode.type !== "TEXT" && !imageRef && !backgroundColor
        ? extractLinearGradient(figNode.fillPaints)
        : undefined;
    const borderColor = extractSolidColor(figNode.strokePaints);
    const borderWidth = borderColor && typeof figNode.strokeWeight === "number" && figNode.strokeWeight > 0
      ? round2(figNode.strokeWeight)
      : undefined;

    const overriddenText = overrides?.textByGuid.get(rawId);
    const rawText = overriddenText ?? figNode.textData?.characters;

    const normalized: NormalizedNode = {
      id: effectiveId,
      name: figNode.name || figNode.type,
      type: figNode.type,
      visible: figNode.visible !== false,
      x: round2(figNode.transform?.m02 ?? 0),
      y: round2(figNode.transform?.m12 ?? 0),
      width: round2(figNode.size?.x ?? 0),
      height: round2(figNode.size?.y ?? 0),
      opacity:
        typeof figNode.opacity === "number" && figNode.opacity < 0.999
          ? round2(figNode.opacity)
          : undefined,
      clipsContent: figNode.type === "FRAME" && figNode.frameMaskDisabled === false ? true : undefined,
      symbolId,
      autoLayout: extractAutoLayout(figNode),
      backgroundColor,
      backgroundGradient,
      borderColor,
      borderWidth,
      borderRadius: extractBorderRadius(figNode),
      shadows: extractShadows(figNode),
      image: imageRef,
      text: typeof rawText === "string" ? rawText : undefined,
      textStyle: extractTextStyle(figNode),
      children: [],
    };

    if (depth < maxDepth) {
      let childFigNodes = getSortedChildren(doc, rawId);
      let nextOverrides = overrides;
      let nextPrefix = idPrefix;
      let nextVisited = visitedSymbols;

      // Resolve INSTANCE children from referenced SYMBOL when inline children are absent
      if (childFigNodes.length === 0 && symbolId && !visitedSymbols.has(symbolId)) {
        const symbolNode = doc.nodeMap.get(symbolId);
        if (symbolNode && symbolNode.phase !== "REMOVED") {
          childFigNodes = getSortedChildren(doc, symbolId);
          nextOverrides = buildOverrideMap(figNode);
          nextPrefix = effectiveId;
          nextVisited = new Set(visitedSymbols);
          nextVisited.add(symbolId);
          // Inherit autoLayout from symbol if instance does not declare one
          if (!normalized.autoLayout) {
            normalized.autoLayout = extractAutoLayout(symbolNode);
          }
          if (!normalized.backgroundColor && !normalized.image) {
            normalized.backgroundColor = extractSolidColor(symbolNode.fillPaints);
          }
          if (!normalized.borderRadius) {
            normalized.borderRadius = extractBorderRadius(symbolNode);
          }
        }
      }

      for (const child of childFigNodes) {
        const childNorm = normalizeNode(
          child,
          canvasName,
          depth + 1,
          nextVisited,
          nextOverrides,
          nextPrefix,
        );
        if (childNorm) {
          normalized.children.push(childNorm);
        }
      }
    }

    if (!nodeIndex[effectiveId]) {
      nodeIndex[effectiveId] = normalized;
    }
    return normalized;
  }

  const rootDocNode = doc.nodes.find((n) => n.type === "DOCUMENT");
  const rootId = (rootDocNode ? nodeId(rootDocNode) : null) ?? "0:0";
  const canvasNodes = getSortedChildren(doc, rootId).filter((n) => n.type === "CANVAS");

  const canvases: NormalizedCanvas[] = [];
  for (const canvas of canvasNodes) {
    const cid = nodeId(canvas);
    if (!cid) continue;
    const canvasName = canvas.name || cid;
    const children: NormalizedNode[] = [];
    for (const topNode of getSortedChildren(doc, cid)) {
      const normalized = normalizeNode(topNode, canvasName, 0, new Set());
      if (normalized) {
        children.push(normalized);
      }
    }
    canvases.push({
      id: cid,
      name: canvasName,
      children,
    });
  }

  const symbols: SymbolSummary[] = [];
  for (const n of doc.nodes) {
    if (n.type !== "SYMBOL" || n.phase === "REMOVED") continue;
    const sid = nodeId(n);
    if (!sid) continue;
    const usage = symbolUsage.get(sid);
    if (!usage || usage.count === 0) continue;
    symbols.push({
      id: sid,
      name: n.name || sid,
      width: round2(n.size?.x ?? 0),
      height: round2(n.size?.y ?? 0),
      usageCount: usage.count,
      usedInCanvases: [...usage.canvases].sort(),
    });
  }
  symbols.sort((a, b) => b.usageCount - a.usageCount || a.id.localeCompare(b.id));

  return {
    sourceFile: path.basename(figPath),
    parsedAt: new Date().toISOString(),
    header: doc.header,
    totalNodeCount: doc.nodes.length,
    imageCount: doc.images.size,
    imageFiles,
    canvases,
    symbols,
    nodeIndex,
  };
}

export function buildLightweightTree(
  parsed: ParsedFigDocument,
  maxDepth = 3,
): LightweightCanvasTree {
  function shrink(node: NormalizedNode, depth: number, limit: number): LightweightNode {
    const lw: LightweightNode = {
      id: node.id,
      name: node.name,
      type: node.type,
      bounds: {
        x: Math.round(node.x),
        y: Math.round(node.y),
        w: Math.round(node.width),
        h: Math.round(node.height),
      },
      childCount: node.children.length,
    };

    if (node.autoLayout) lw.layout = node.autoLayout.mode;
    if (node.symbolId) lw.symbolId = node.symbolId;
    if (node.image) lw.hasImage = true;
    if (node.text) {
      const compact = node.text.replace(/\s+/g, " ").trim();
      if (compact.length > 0) {
        lw.textPreview = compact.length > 80 ? `${compact.slice(0, 77)}...` : compact;
      }
    }

    if (depth < limit && node.children.length > 0) {
      const kept: LightweightNode[] = [];
      let omittedVectors = 0;
      for (const child of node.children) {
        if (
          VECTOR_PRIMITIVE_TYPES.has(child.type) &&
          child.children.length === 0 &&
          !child.image &&
          !child.text
        ) {
          omittedVectors += 1;
          continue;
        }
        kept.push(shrink(child, depth + 1, limit));
      }
      if (omittedVectors > 0) {
        lw.omittedVectorCount = omittedVectors;
      }
      if (kept.length > 0) {
        lw.children = kept;
      }
    }

    return lw;
  }

  return {
    sourceFile: parsed.sourceFile,
    parsedAt: parsed.parsedAt,
    stats: {
      totalNodes: parsed.totalNodeCount,
      canvasCount: parsed.canvases.length,
      imageCount: parsed.imageCount,
      symbolCount: parsed.symbols.length,
    },
    symbols: parsed.symbols.slice(0, 100),
    canvases: parsed.canvases.map((c) => {
      const isAuxiliary = /^(internal only canvas|thum?b?nail|参考)/i.test(c.name.trim());
      const limit = isAuxiliary ? Math.min(1, maxDepth) : maxDepth;
      return {
        id: c.id,
        name: c.name,
        childCount: c.children.length,
        children: c.children.map((child) => shrink(child, 0, limit)),
      };
    }),
  };
}
