import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  extractRenderableGradientFill,
  nodeId,
  parseFig,
  resolveGradientGeometry,
  resolveVectorNodePaths,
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
  NormalizedMaskClip,
  NormalizedNode,
  NormalizedShadow,
  NormalizedSvgPath,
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
  for (let i = paints.length - 1; i >= 0; i--) {
    const p = paints[i];
    if (p.visible === false) continue;
    if (p.type === "IMAGE" || p.type === "VIDEO") {
      const hex = hashToHex(p.image?.hash) ?? hashToHex(p.imageThumbnail?.hash);
      if (hex && imageFiles[hex]) {
        return {
          hash: hex,
          filename: imageFiles[hex],
          scaleMode: (p as unknown as Record<string, unknown>).imageScaleMode as string | undefined,
          isVideoPoster: p.type === "VIDEO" ? true : undefined,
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

function extractLinearGradient(
  paints: FigPaint[] | undefined,
  width: number,
  height: number,
): string | undefined {
  if (!paints) return undefined;
  const grad = extractRenderableGradientFill(paints);
  if (!grad || grad.type !== "linear" || !grad.stops?.length) {
    return undefined;
  }

  let angleDeg = 180;
  if (width > 0 && height > 0) {
    const geom = resolveGradientGeometry(grad, width, height);
    if (geom && geom.type === "linear") {
      const dx = geom.end.x - geom.start.x;
      const dy = geom.end.y - geom.start.y;
      if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4) {
        angleDeg = round2(((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360);
      }
    }
  }

  const stops = grad.stops
    .map((s) => `${formatCssColor(s.color, grad.opacity ?? 1)} ${round2((s.position ?? 0) * 100)}%`)
    .join(", ");
  return `linear-gradient(${angleDeg}deg, ${stops})`;
}

function extractBorderRadius(node: FigNode): string | undefined {
  if (node.type === "ELLIPSE") {
    return "50%";
  }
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

  // In Figma's Kiwi schema, stackHorizontalPadding = left, stackVerticalPadding = top,
  // while stackPaddingRight / stackPaddingBottom default to 0 when omitted.
  const left = round2(Number(node.stackPaddingLeft ?? node.stackHorizontalPadding ?? 0));
  const top = round2(Number(node.stackPaddingTop ?? node.stackVerticalPadding ?? 0));
  const right = round2(Number(node.stackPaddingRight ?? 0));
  const bottom = round2(Number(node.stackPaddingBottom ?? 0));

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

  if (typeof node.textAutoResize === "string") {
    style.autoResize = node.textAutoResize;
  }

  return style;
}

function extractSvgPaths(doc: FigDocument, node: FigNode): NormalizedSvgPath[] | undefined {
  if (!VECTOR_PRIMITIVE_TYPES.has(node.type)) return undefined;

  const result: NormalizedSvgPath[] = [];
  const defaultFill = extractSolidColor(node.fillPaints);
  const defaultStroke = extractSolidColor(node.strokePaints);
  const defaultStrokeWidth =
    typeof node.strokeWeight === "number" && node.strokeWeight > 0 ? round2(node.strokeWeight) : 1;

  try {
    const resolved = resolveVectorNodePaths(doc, node);
    for (const f of resolved.fill) {
      if (!f.svgPath) continue;
      const paintColor = extractSolidColor(f.paints) ?? defaultFill;
      if (!paintColor) continue;
      result.push({
        d: f.svgPath,
        fill: paintColor,
        fillRule: f.windingRule === "ODD" ? "evenodd" : "nonzero",
      });
    }
    for (const s of resolved.stroke) {
      if (!s.svgPath) continue;
      const strokeColor = extractSolidColor(s.paints) ?? defaultStroke ?? defaultFill;
      if (!strokeColor) continue;
      result.push({
        d: s.svgPath,
        fill: strokeColor,
      });
    }
  } catch {
    // Fallback for primitives without blobs
  }

  // Fallback for LINE or ELLIPSE without encoded geometry blobs
  if (result.length === 0) {
    const w = round2(node.size?.x ?? 0);
    const h = round2(node.size?.y ?? 0);
    if (node.type === "LINE" && defaultStroke && w > 0) {
      result.push({
        d: `M 0 0 L ${w} 0`,
        stroke: defaultStroke,
        strokeWidth: defaultStrokeWidth,
      });
    } else if (node.type === "ELLIPSE" && w > 0 && h > 0 && (defaultFill || defaultStroke)) {
      const rx = round2(w / 2);
      const ry = round2(h / 2);
      result.push({
        d: `M ${rx} 0 A ${rx} ${ry} 0 1 0 ${rx} ${h} A ${rx} ${ry} 0 1 0 ${rx} 0 Z`,
        fill: defaultFill,
        stroke: defaultStroke,
        strokeWidth: defaultStroke ? defaultStrokeWidth : undefined,
      });
    }
  }

  return result.length > 0 ? result : undefined;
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

function extractRotationDeg(transform: FigNode["transform"]): number | undefined {
  if (!transform) return undefined;
  const angle = Math.atan2(transform.m10 ?? 0, transform.m00 ?? 1) * (180 / Math.PI);
  const rounded = round2(angle);
  return Math.abs(rounded) >= 0.5 ? rounded : undefined;
}

function extractMaskClip(doc: FigDocument, maskNode: FigNode): NormalizedMaskClip | undefined {
  const paths: string[] = [];
  try {
    const resolved = resolveVectorNodePaths(doc, maskNode);
    for (const f of resolved.fill) {
      if (f.svgPath) paths.push(f.svgPath);
    }
  } catch {
    // Fallback to primitive bounds
  }
  const w = round2(maskNode.size?.x ?? 0);
  const h = round2(maskNode.size?.y ?? 0);
  if (paths.length === 0 && w > 0 && h > 0) {
    if (maskNode.type === "ELLIPSE") {
      const rx = round2(w / 2);
      const ry = round2(h / 2);
      paths.push(`M ${rx} 0 A ${rx} ${ry} 0 1 0 ${rx} ${h} A ${rx} ${ry} 0 1 0 ${rx} 0 Z`);
    } else {
      paths.push(`M 0 0 H ${w} V ${h} H 0 Z`);
    }
  }
  if (paths.length === 0) return undefined;

  const t = maskNode.transform;
  const matrix: [number, number, number, number, number, number] = [
    round2(t?.m00 ?? 1),
    round2(t?.m10 ?? 0),
    round2(t?.m01 ?? 0),
    round2(t?.m11 ?? 1),
    round2(t?.m02 ?? 0),
    round2(t?.m12 ?? 0),
  ];
  return { paths, matrix };
}

function scaleNodeSubtree(node: NormalizedNode, sx: number, sy: number): void {
  if (Math.abs(sx - 1) < 0.005 && Math.abs(sy - 1) < 0.005) return;
  if (node.maskClip) {
    const [a, b, c, d, e, f] = node.maskClip.matrix;
    node.maskClip.matrix = [round2(a * sx), round2(b * sy), round2(c * sx), round2(d * sy), round2(e * sx), round2(f * sy)];
  }
  for (const child of node.children) {
    child.x = round2(child.x * sx);
    child.y = round2(child.y * sy);
    child.width = round2(child.width * sx);
    child.height = round2(child.height * sy);
    if (child.autoLayout) {
      child.autoLayout.gap = round2(child.autoLayout.gap * ((sx + sy) / 2));
      child.autoLayout.padding.top = round2(child.autoLayout.padding.top * sy);
      child.autoLayout.padding.bottom = round2(child.autoLayout.padding.bottom * sy);
      child.autoLayout.padding.left = round2(child.autoLayout.padding.left * sx);
      child.autoLayout.padding.right = round2(child.autoLayout.padding.right * sx);
    }
    if (child.textStyle?.fontSize) {
      child.textStyle.fontSize = round2(child.textStyle.fontSize * Math.min(sx, sy));
    }
    scaleNodeSubtree(child, sx, sy);
  }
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

    const rawWidth = round2(figNode.size?.x ?? 0);
    const rawHeight = round2(figNode.size?.y ?? 0);
    const rawRotation = extractRotationDeg(figNode.transform);
    const isVerticalRotatedLine =
      figNode.type === "LINE" &&
      rawWidth > 0 &&
      rawHeight <= 1 &&
      rawRotation !== undefined &&
      Math.abs(Math.abs(rawRotation) - 90) <= 5;

    const strokeW = typeof figNode.strokeWeight === "number" && figNode.strokeWeight > 0 ? round2(figNode.strokeWeight) : 1;
    const width = isVerticalRotatedLine ? strokeW : rawWidth;
    const height = isVerticalRotatedLine ? rawWidth : rawHeight;
    const rotation = isVerticalRotatedLine ? undefined : rawRotation;
    const imageRef = extractImageRef(figNode.fillPaints, imageFiles);
    const svgPaths = isVerticalRotatedLine
      ? (() => {
          const stroke = extractSolidColor(figNode.strokePaints) ?? extractSolidColor(figNode.fillPaints);
          return stroke
            ? [{ d: `M ${round2(strokeW / 2)} 0 L ${round2(strokeW / 2)} ${rawWidth}`, stroke, strokeWidth: strokeW }]
            : undefined;
        })()
      : !imageRef
        ? extractSvgPaths(doc, figNode)
        : undefined;
    const isVector = Boolean(svgPaths);

    const backgroundColor =
      figNode.type !== "TEXT" && !imageRef && !isVector ? extractSolidColor(figNode.fillPaints) : undefined;
    const backgroundGradient =
      figNode.type !== "TEXT" && !imageRef && !isVector && !backgroundColor
        ? extractLinearGradient(figNode.fillPaints, width, height)
        : undefined;
    const borderColor = !isVector ? extractSolidColor(figNode.strokePaints) : undefined;
    const borderWidth =
      borderColor && typeof figNode.strokeWeight === "number" && figNode.strokeWeight > 0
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
      width,
      height,
      rotation,
      opacity:
        typeof figNode.opacity === "number" && figNode.opacity < 0.999
          ? round2(figNode.opacity)
          : undefined,
      clipsContent: figNode.type === "FRAME" && figNode.frameMaskDisabled === false ? true : undefined,
      symbolId,
      autoLayout: extractAutoLayout(figNode),
      flexGrow: typeof figNode.stackChildPrimaryGrow === "number" && figNode.stackChildPrimaryGrow > 0
        ? figNode.stackChildPrimaryGrow
        : undefined,
      alignSelf: typeof figNode.stackChildAlignSelf === "string" ? figNode.stackChildAlignSelf : undefined,
      layoutPositioning: typeof figNode.stackPositioning === "string" ? figNode.stackPositioning : undefined,
      backgroundColor,
      backgroundGradient,
      borderColor,
      borderWidth,
      borderRadius: !isVector ? extractBorderRadius(figNode) : undefined,
      shadows: extractShadows(figNode),
      image: imageRef,
      svgPaths,
      svgViewBox: svgPaths ? { w: width, h: height } : undefined,
      text: typeof rawText === "string" ? rawText : undefined,
      textStyle: extractTextStyle(figNode),
      children: [],
    };

    if (depth < maxDepth) {
      let childFigNodes = getSortedChildren(doc, rawId);
      let nextOverrides = overrides;
      let nextPrefix = idPrefix;
      let nextVisited = visitedSymbols;
      let scaleRatio: { x: number; y: number } | null = null;

      // Resolve INSTANCE children from referenced SYMBOL when inline children are absent
      if (childFigNodes.length === 0 && symbolId && !visitedSymbols.has(symbolId)) {
        const symbolNode = doc.nodeMap.get(symbolId);
        if (symbolNode && symbolNode.phase !== "REMOVED") {
          childFigNodes = getSortedChildren(doc, symbolId);
          nextOverrides = buildOverrideMap(figNode);
          nextPrefix = effectiveId;
          nextVisited = new Set(visitedSymbols);
          nextVisited.add(symbolId);

          if (!normalized.autoLayout) {
            normalized.autoLayout = extractAutoLayout(symbolNode);
          }
          if (!normalized.backgroundColor && !normalized.backgroundGradient && !normalized.image) {
            normalized.backgroundColor = extractSolidColor(symbolNode.fillPaints);
            if (!normalized.backgroundColor) {
              normalized.backgroundGradient = extractLinearGradient(symbolNode.fillPaints, width, height);
            }
          }
          if (!normalized.borderRadius) {
            normalized.borderRadius = extractBorderRadius(symbolNode);
          }
          if (!normalized.borderColor) {
            const symStroke = extractSolidColor(symbolNode.strokePaints);
            if (symStroke && typeof symbolNode.strokeWeight === "number" && symbolNode.strokeWeight > 0) {
              normalized.borderColor = symStroke;
              normalized.borderWidth = round2(symbolNode.strokeWeight);
            }
          }

          const symW = symbolNode.size?.x ?? 0;
          const symH = symbolNode.size?.y ?? 0;
          const uniform = typeof figNode.symbolData?.uniformScaleFactor === "number"
            ? figNode.symbolData.uniformScaleFactor
            : null;
          if (uniform && Math.abs(uniform - 1) > 0.005) {
            scaleRatio = { x: uniform, y: uniform };
          } else if (symW > 0 && symH > 0 && width > 0 && height > 0) {
            const rx = width / symW;
            const ry = height / symH;
            if (Math.abs(rx - 1) > 0.02 || Math.abs(ry - 1) > 0.02) {
              // Only scale children proportionally for non-auto-layout symbol instances (e.g. logos/icons)
              if (!normalized.autoLayout) {
                scaleRatio = { x: rx, y: ry };
              }
            }
          }
        }
      }

      for (const child of childFigNodes) {
        if (child.mask === true && !normalized.maskClip) {
          const clip = extractMaskClip(doc, child);
          if (clip) {
            normalized.maskClip = clip;
            continue;
          }
        }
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

      // Auto-layout children render in visual axis order (y for VERTICAL, x for HORIZONTAL)
      if (normalized.autoLayout && normalized.children.length > 1) {
        if (normalized.autoLayout.mode === "VERTICAL") {
          normalized.children.sort((a, b) => a.y - b.y || a.x - b.x);
        } else if (normalized.autoLayout.mode === "HORIZONTAL") {
          normalized.children.sort((a, b) => a.x - b.x || a.y - b.y);
        }
      }

      if (scaleRatio) {
        scaleNodeSubtree(normalized, scaleRatio.x, scaleRatio.y);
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
