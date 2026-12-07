import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  extractRenderableGradientFill,
  getBlobBytes,
  nodeId,
  parseFig,
  parseVectorNetworkBlob,
  resolveGradientGeometry,
  resolveVectorNodePaths,
  type FigColor,
  type FigDocument,
  type FigNode,
  type FigPaint,
  type VectorNetwork,
} from "openfig-core";
import type {
  LightweightCanvasTree,
  LightweightNode,
  NormalizedAutoLayout,
  NormalizedBorderSides,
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
          opacity: typeof p.opacity === "number" && p.opacity < 0.999 ? round2(p.opacity) : undefined,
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

function extractBorderInfo(
  node: FigNode,
  isVector: boolean,
): { borderColor?: string; borderWidth?: number; borderSides?: NormalizedBorderSides } {
  if (isVector) return {};
  const color = extractSolidColor(node.strokePaints);
  if (!color) return {};

  if (node.borderStrokeWeightsIndependent === true) {
    const top = round2(Number(node.borderTopWeight ?? 0));
    const right = round2(Number(node.borderRightWeight ?? 0));
    const bottom = round2(Number(node.borderBottomWeight ?? 0));
    const left = round2(Number(node.borderLeftWeight ?? 0));
    if (top <= 0 && right <= 0 && bottom <= 0 && left <= 0) {
      return {};
    }
    if (top === right && right === bottom && bottom === left) {
      return { borderColor: color, borderWidth: top };
    }
    return {
      borderColor: color,
      borderSides: { top, right, bottom, left },
    };
  }

  if (typeof node.strokeWeight === "number" && node.strokeWeight > 0) {
    return { borderColor: color, borderWidth: round2(node.strokeWeight) };
  }
  return {};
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
    counterGap: typeof node.stackCounterSpacing === "number" ? round2(node.stackCounterSpacing) : undefined,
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

function resolveDominantTextStyleOverride(
  td:
    | {
        characterStyleIDs?: number[];
        styleOverrideTable?: Array<Record<string, unknown>>;
      }
    | undefined,
): Record<string, unknown> | undefined {
  if (!td || !Array.isArray(td.characterStyleIDs) || !Array.isArray(td.styleOverrideTable)) {
    return undefined;
  }
  const ids = td.characterStyleIDs;
  if (ids.length === 0 || td.styleOverrideTable.length === 0) return undefined;

  const counts = new Map<number, number>();
  for (const sid of ids) {
    counts.set(sid, (counts.get(sid) ?? 0) + 1);
  }
  let topId = 0;
  let topCount = 0;
  for (const [sid, count] of counts) {
    if (count > topCount) {
      topId = sid;
      topCount = count;
    }
  }
  if (topId === 0 || topCount * 2 <= ids.length) return undefined;
  return td.styleOverrideTable.find((entry) => entry.styleID === topId);
}

function extractTextStyle(
  doc: FigDocument,
  node: FigNode,
  overriddenText?: string,
  fillOverrideState?: { hasNodeFillOverride: boolean; hasTextStyleOverride: boolean },
): NormalizedTextStyle | undefined {
  if (node.type !== "TEXT") return undefined;
  const style: NormalizedTextStyle = {};
  const dominantOverride = resolveDominantTextStyleOverride(
    node.textData as
      | { characterStyleIDs?: number[]; styleOverrideTable?: Array<Record<string, unknown>> }
      | undefined,
  );

  const effFontName =
    (dominantOverride?.fontName as { family?: string; style?: string } | undefined) ?? node.fontName;
  if (effFontName?.family) style.fontFamily = effFontName.family;
  if (effFontName?.style) {
    style.fontStyle = effFontName.style;
    style.fontWeight = inferFontWeight(effFontName.style);
  }
  const effFontSize =
    typeof dominantOverride?.fontSize === "number" && dominantOverride.fontSize > 0
      ? dominantOverride.fontSize
      : node.fontSize;
  if (typeof effFontSize === "number" && effFontSize > 0) {
    style.fontSize = round2(effFontSize);
  }

  const lh = node.lineHeight as { value?: number; units?: string } | undefined;
  const baselines = node.derivedTextData?.baselines as unknown[] | undefined;
  const originalChars = node.textData?.characters ?? "";
  const effectiveChars = overriddenText ?? originalChars;
  const textChangedByOverride = overriddenText !== undefined && overriddenText !== originalChars;
  // In Figma Kiwi, derivedTextData.baselines reflects visual wrapped lines (whereas derivedLines counts paragraphs).
  const isSingleLine =
    node.textAutoResize === "WIDTH_AND_HEIGHT" ||
    (!textChangedByOverride &&
      Array.isArray(baselines) &&
      baselines.length === 1 &&
      !/[\n\u2028\u2029]/.test(effectiveChars));

  if (isSingleLine) {
    style.isSingleLine = true;
  }

  if (lh && typeof lh.value === "number" && lh.value > 0) {
    if (lh.units === "PIXELS") {
      style.lineHeight = `${round2(lh.value)}px`;
    } else if (lh.units === "RAW") {
      style.lineHeight = `${round2(lh.value)}`;
    } else if (lh.units === "PERCENT") {
      // In Figma Kiwi, { value: 100, units: "PERCENT" } represents "Auto" line height
      style.lineHeight = Math.abs(lh.value - 100) < 0.001 ? "normal" : `${round2(lh.value / 100)}`;
    }
  } else {
    // Figma Auto line height (value: 0 or omitted) maps to CSS "normal" instead of inheriting body's 1.6
    style.lineHeight = "normal";
  }

  const leadingTrim = (node as unknown as Record<string, unknown>).leadingTrim;
  if (typeof leadingTrim === "string" && leadingTrim !== "NONE") {
    style.leadingTrim = leadingTrim;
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

  // Text color precedence:
  // 1. Dominant rich-text styleOverrideTable fill (unless superseded by an instance-level fill override without its own textData style table)
  // 2. Node-level effective fillPaints (already resolved from symbolOverrides / styleIdForFill / base fillPaints)
  const allowRichFill =
    !fillOverrideState?.hasNodeFillOverride || fillOverrideState.hasTextStyleOverride;
  const richFillPaints = allowRichFill
    ? resolveStylePaints(
        doc,
        dominantOverride?.styleIdForFill,
        Array.isArray(dominantOverride?.fillPaints) ? (dominantOverride.fillPaints as FigPaint[]) : undefined,
      )
    : undefined;
  const color = extractSolidColor(richFillPaints) ?? extractSolidColor(node.fillPaints);
  if (color) style.color = color;

  if (typeof node.textAutoResize === "string") {
    style.autoResize = node.textAutoResize;
  }

  const lines = (node.textData as { lines?: Array<{ lineType?: string }> } | undefined)?.lines;
  if (Array.isArray(lines) && lines.length > 0) {
    const firstType = lines[0]?.lineType;
    if (
      (firstType === "UNORDERED_LIST" || firstType === "ORDERED_LIST") &&
      lines.every((l) => l.lineType === firstType)
    ) {
      style.listType = firstType;
    }
  }

  return style;
}

function mapSvgStrokeCap(cap: unknown): string | undefined {
  if (cap === "ROUND") return "round";
  if (cap === "SQUARE") return "square";
  return undefined;
}

function mapSvgStrokeJoin(join: unknown): string | undefined {
  if (join === "ROUND") return "round";
  if (join === "BEVEL") return "bevel";
  return undefined;
}

function vectorNetworkToSvgPaths(
  network: VectorNetwork,
  scaleX: number,
  scaleY: number,
  fillColor?: string,
  strokeColor?: string,
  strokeWidth?: number,
  strokeOpts?: { cap?: string; join?: string; nonScaling?: boolean },
): NormalizedSvgPath[] {
  const out: NormalizedSvgPath[] = [];
  const { vertices, segments, regions } = network;
  if (!vertices.length || !segments.length) return out;

  const sx = (x: number) => round2(x * scaleX);
  const sy = (y: number) => round2(y * scaleY);

  const buildLoopPath = (loopSegIndices: number[]): string => {
    if (loopSegIndices.length === 0) return "";
    const parts: string[] = [];

    // Determine starting vertex by checking shared vertex between first and second segment
    let currVertex = segments[loopSegIndices[0]]?.start.vertex ?? 0;
    if (loopSegIndices.length > 1) {
      const s0 = segments[loopSegIndices[0]];
      const s1 = segments[loopSegIndices[1]];
      if (s0 && s1) {
        if (s0.start.vertex === s1.start.vertex || s0.start.vertex === s1.end.vertex) {
          currVertex = s0.end.vertex;
        } else {
          currVertex = s0.start.vertex;
        }
      }
    }

    const vStart = vertices[currVertex];
    if (!vStart) return "";
    parts.push(`M${sx(vStart.x)} ${sy(vStart.y)}`);

    for (const segIdx of loopSegIndices) {
      const seg = segments[segIdx];
      if (!seg) continue;
      const forward = seg.start.vertex === currVertex;
      const fromEnd = forward ? seg.start : seg.end;
      const toEnd = forward ? seg.end : seg.start;
      const vFrom = vertices[fromEnd.vertex];
      const vTo = vertices[toEnd.vertex];
      if (!vFrom || !vTo) continue;

      if (seg.isStraight) {
        parts.push(`L${sx(vTo.x)} ${sy(vTo.y)}`);
      } else {
        const c1x = sx(vFrom.x + fromEnd.dx);
        const c1y = sy(vFrom.y + fromEnd.dy);
        const c2x = sx(vTo.x + toEnd.dx);
        const c2y = sy(vTo.y + toEnd.dy);
        parts.push(`C${c1x} ${c1y} ${c2x} ${c2y} ${sx(vTo.x)} ${sy(vTo.y)}`);
      }
      currVertex = toEnd.vertex;
    }

    parts.push("Z");
    return parts.join("");
  };

  if (regions.length > 0 && fillColor) {
    for (const region of regions) {
      const d = region.loops.map(buildLoopPath).filter(Boolean).join(" ");
      if (d) {
        out.push({
          d,
          fill: fillColor,
          fillRule: region.windingRule === "ODD" ? "evenodd" : "nonzero",
        });
      }
    }
  } else if (strokeColor) {
    const parts: string[] = [];
    for (const seg of segments) {
      const vFrom = vertices[seg.start.vertex];
      const vTo = vertices[seg.end.vertex];
      if (!vFrom || !vTo) continue;
      parts.push(`M${sx(vFrom.x)} ${sy(vFrom.y)}`);
      if (seg.isStraight) {
        parts.push(`L${sx(vTo.x)} ${sy(vTo.y)}`);
      } else {
        parts.push(
          `C${sx(vFrom.x + seg.start.dx)} ${sy(vFrom.y + seg.start.dy)} ${sx(vTo.x + seg.end.dx)} ${sy(vTo.y + seg.end.dy)} ${sx(vTo.x)} ${sy(vTo.y)}`,
        );
      }
    }
    if (parts.length > 0) {
      out.push({
        d: parts.join(" "),
        stroke: strokeColor,
        strokeWidth: strokeWidth ?? 1,
        strokeLinecap: strokeOpts?.cap,
        strokeLinejoin: strokeOpts?.join,
        vectorEffect: strokeOpts?.nonScaling ? "non-scaling-stroke" : undefined,
      });
    }
  }

  return out;
}

function extractSvgPaths(
  doc: FigDocument,
  node: FigNode,
  preferCenterlineStroke = false,
): NormalizedSvgPath[] | undefined {
  if (!VECTOR_PRIMITIVE_TYPES.has(node.type)) return undefined;

  const result: NormalizedSvgPath[] = [];
  const defaultFill = extractSolidColor(node.fillPaints);
  const defaultStroke = extractSolidColor(node.strokePaints);
  const defaultStrokeWidth =
    typeof node.strokeWeight === "number" && node.strokeWeight > 0 ? round2(node.strokeWeight) : 1;
  const rawRec = node as unknown as Record<string, unknown>;
  const strokeCap = mapSvgStrokeCap(rawRec.strokeCap);
  const strokeJoin = mapSvgStrokeJoin(rawRec.strokeJoin);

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
    if (!preferCenterlineStroke) {
      for (const s of resolved.stroke) {
        if (!s.svgPath) continue;
        const strokeColor = extractSolidColor(s.paints) ?? defaultStroke ?? defaultFill;
        if (!strokeColor) continue;
        result.push({
          d: s.svgPath,
          fill: strokeColor,
        });
      }
    }
  } catch {
    // Fallback below
  }

  // Decode vectorNetworkBlob when fillGeometry/strokeGeometry is absent or strokeWeight was overridden
  if (result.length === 0 || (preferCenterlineStroke && defaultStroke)) {
    const vd = node.vectorData as
      | { vectorNetworkBlob?: number; normalizedSize?: { x: number; y: number } }
      | undefined;
    if (vd && typeof vd.vectorNetworkBlob === "number") {
      try {
        const bytes = getBlobBytes(doc, vd.vectorNetworkBlob);
        if (bytes) {
          const network = parseVectorNetworkBlob(bytes);
          const normW = vd.normalizedSize?.x || node.size?.x || 1;
          const normH = vd.normalizedSize?.y || node.size?.y || 1;
          const sx = (node.size?.x || normW) / normW;
          const sy = (node.size?.y || normH) / normH;
          result.push(
            ...vectorNetworkToSvgPaths(
              network,
              sx,
              sy,
              result.length === 0 ? defaultFill : undefined,
              defaultStroke,
              defaultStrokeWidth,
              { cap: strokeCap, join: strokeJoin, nonScaling: preferCenterlineStroke },
            ),
          );
        }
      } catch {
        // Ignore malformed vector blobs
      }
    }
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

function getSortedChildren(doc: FigDocument, parentId: string, includeHidden = false): FigNode[] {
  const raw = doc.childrenMap.get(parentId);
  if (!raw || raw.length === 0) return [];
  return [...raw]
    .filter(
      (child) =>
        child.phase !== "REMOVED" &&
        (includeHidden || child.visible !== false) &&
        !NON_UI_TYPES.has(child.type),
    )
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

interface OverrideTextData {
  characters?: string;
  characterStyleIDs?: number[];
  styleOverrideTable?: Array<Record<string, unknown>>;
  lines?: Array<{ lineType?: string }>;
}

interface ScopedOverride {
  path: string[];
  text?: string;
  textData?: OverrideTextData;
  visible?: boolean;
  fillPaints?: FigPaint[];
  strokePaints?: FigPaint[];
  styleIdForFill?: unknown;
  styleIdForStrokeFill?: unknown;
  overriddenSymbolId?: string;
  fontName?: { family?: string; style?: string };
  fontSize?: number;
  lineHeight?: { value?: number; units?: string };
  letterSpacing?: { value?: number; units?: string };
  textAlignHorizontal?: string;
  leadingTrim?: string;
  styleIdForText?: unknown;
  strokeWeight?: number;
  strokeCap?: string;
  strokeJoin?: string;
}

interface DirectNodeOverride {
  text?: string;
  textData?: OverrideTextData;
  visible?: boolean;
  fillPaints?: FigPaint[];
  strokePaints?: FigPaint[];
  styleIdForFill?: unknown;
  styleIdForStrokeFill?: unknown;
  overriddenSymbolId?: string;
  fontName?: { family?: string; style?: string };
  fontSize?: number;
  lineHeight?: { value?: number; units?: string };
  letterSpacing?: { value?: number; units?: string };
  textAlignHorizontal?: string;
  leadingTrim?: string;
  styleIdForText?: unknown;
  strokeWeight?: number;
  strokeCap?: string;
  strokeJoin?: string;
}

function parseOverrideArray(rawOverrides: Array<Record<string, unknown>> | undefined): ScopedOverride[] {
  if (!Array.isArray(rawOverrides) || rawOverrides.length === 0) return [];

  const entries: ScopedOverride[] = [];
  for (const ov of rawOverrides) {
    const pathGuids = (ov.guidPath as { guids?: Array<{ sessionID: number; localID: number }> } | undefined)?.guids;
    if (!Array.isArray(pathGuids) || pathGuids.length === 0) continue;
    const pathIds = pathGuids.map(guidToString).filter((s): s is string => Boolean(s));
    if (pathIds.length === 0) continue;

    const entry: ScopedOverride = { path: pathIds };
    const textData = ov.textData as OverrideTextData | undefined;
    if (textData && typeof textData === "object") {
      if (typeof textData.characters === "string") {
        entry.text = textData.characters;
      }
      if (
        Array.isArray(textData.characterStyleIDs) ||
        Array.isArray(textData.styleOverrideTable) ||
        Array.isArray(textData.lines)
      ) {
        entry.textData = textData;
      }
    }
    if (typeof ov.visible === "boolean") {
      entry.visible = ov.visible;
    }
    if (Array.isArray(ov.fillPaints)) {
      entry.fillPaints = ov.fillPaints as FigPaint[];
    }
    if (Array.isArray(ov.strokePaints)) {
      entry.strokePaints = ov.strokePaints as FigPaint[];
    }
    if (ov.styleIdForFill) {
      entry.styleIdForFill = ov.styleIdForFill;
    }
    if (ov.styleIdForStrokeFill) {
      entry.styleIdForStrokeFill = ov.styleIdForStrokeFill;
    }
    const swappedSym = guidToString(ov.overriddenSymbolID as { sessionID: number; localID: number } | undefined);
    if (swappedSym) {
      entry.overriddenSymbolId = swappedSym;
    }
    if (ov.fontName && typeof ov.fontName === "object") {
      entry.fontName = ov.fontName as { family?: string; style?: string };
    }
    if (typeof ov.fontSize === "number" && ov.fontSize > 0) {
      entry.fontSize = ov.fontSize;
    }
    if (ov.lineHeight && typeof ov.lineHeight === "object") {
      entry.lineHeight = ov.lineHeight as { value?: number; units?: string };
    }
    if (ov.letterSpacing && typeof ov.letterSpacing === "object") {
      entry.letterSpacing = ov.letterSpacing as { value?: number; units?: string };
    }
    if (typeof ov.textAlignHorizontal === "string") {
      entry.textAlignHorizontal = ov.textAlignHorizontal;
    }
    if (typeof ov.leadingTrim === "string") {
      entry.leadingTrim = ov.leadingTrim;
    }
    if (ov.styleIdForText) {
      entry.styleIdForText = ov.styleIdForText;
    }
    if (typeof ov.strokeWeight === "number" && ov.strokeWeight > 0) {
      entry.strokeWeight = ov.strokeWeight;
    }
    if (typeof ov.strokeCap === "string") {
      entry.strokeCap = ov.strokeCap;
    }
    if (typeof ov.strokeJoin === "string") {
      entry.strokeJoin = ov.strokeJoin;
    }

    if (Object.keys(entry).length > 1) {
      entries.push(entry);
    }
  }
  return entries;
}

function extractOverrideEntries(node: FigNode): ScopedOverride[] {
  // derivedSymbolData provides lower-priority fallback entries; symbolOverrides takes precedence
  const derived = parseOverrideArray(
    (node as unknown as { derivedSymbolData?: Array<Record<string, unknown>> }).derivedSymbolData,
  );
  const direct = parseOverrideArray(
    node.symbolData?.symbolOverrides as Array<Record<string, unknown>> | undefined,
  );
  return derived.length > 0 ? [...derived, ...direct] : direct;
}

function resolveDirectOverride(
  overrides: ScopedOverride[] | undefined,
  rawId: string,
  overrideKey?: string,
): DirectNodeOverride | undefined {
  if (!overrides || overrides.length === 0) return undefined;
  let merged: DirectNodeOverride | undefined;
  for (const ov of overrides) {
    if (ov.path.length === 1 && (ov.path[0] === rawId || (overrideKey && ov.path[0] === overrideKey))) {
      if (!merged) merged = {};
      if (ov.text !== undefined) merged.text = ov.text;
      if (ov.textData !== undefined) merged.textData = ov.textData;
      if (ov.visible !== undefined) merged.visible = ov.visible;
      if (ov.fillPaints !== undefined) merged.fillPaints = ov.fillPaints;
      if (ov.strokePaints !== undefined) merged.strokePaints = ov.strokePaints;
      if (ov.styleIdForFill !== undefined) merged.styleIdForFill = ov.styleIdForFill;
      if (ov.styleIdForStrokeFill !== undefined) merged.styleIdForStrokeFill = ov.styleIdForStrokeFill;
      if (ov.overriddenSymbolId !== undefined) merged.overriddenSymbolId = ov.overriddenSymbolId;
      if (ov.fontName !== undefined) merged.fontName = ov.fontName;
      if (ov.fontSize !== undefined) merged.fontSize = ov.fontSize;
      if (ov.lineHeight !== undefined) merged.lineHeight = ov.lineHeight;
      if (ov.letterSpacing !== undefined) merged.letterSpacing = ov.letterSpacing;
      if (ov.textAlignHorizontal !== undefined) merged.textAlignHorizontal = ov.textAlignHorizontal;
      if (ov.leadingTrim !== undefined) merged.leadingTrim = ov.leadingTrim;
      if (ov.styleIdForText !== undefined) merged.styleIdForText = ov.styleIdForText;
      if (ov.strokeWeight !== undefined) merged.strokeWeight = ov.strokeWeight;
      if (ov.strokeCap !== undefined) merged.strokeCap = ov.strokeCap;
      if (ov.strokeJoin !== undefined) merged.strokeJoin = ov.strokeJoin;
    }
  }
  return merged;
}

function scopeOverridesForNestedInstance(
  parentOverrides: ScopedOverride[] | undefined,
  instanceRawId: string,
  instanceOverrideKey: string | undefined,
  ownEntries: ScopedOverride[],
): ScopedOverride[] {
  const result: ScopedOverride[] = [...ownEntries];
  if (parentOverrides && parentOverrides.length > 0) {
    for (const ov of parentOverrides) {
      if (
        ov.path.length >= 2 &&
        (ov.path[0] === instanceRawId || (instanceOverrideKey && ov.path[0] === instanceOverrideKey))
      ) {
        result.push({ ...ov, path: ov.path.slice(1) });
      }
    }
  }
  return result;
}

function resolveStylePaints(
  doc: FigDocument,
  styleRef: unknown,
  fallback: FigPaint[] | undefined,
): FigPaint[] | undefined {
  const guid = (styleRef as { guid?: { sessionID: number; localID: number } } | undefined)?.guid;
  const styleId = guidToString(guid);
  if (styleId) {
    const styleNode = doc.nodeMap.get(styleId);
    if (styleNode && Array.isArray(styleNode.fillPaints) && styleNode.fillPaints.length > 0) {
      return styleNode.fillPaints;
    }
  }
  return fallback;
}

function extractRotationDeg(transform: FigNode["transform"]): number | undefined {
  if (!transform) return undefined;
  const angle = Math.atan2(transform.m10 ?? 0, transform.m00 ?? 1) * (180 / Math.PI);
  const rounded = round2(angle);
  return Math.abs(rounded) >= 0.5 ? rounded : undefined;
}

function extractLinearTransform(
  transform: FigNode["transform"],
): [number, number, number, number] | undefined {
  if (!transform) return undefined;
  const a = round2(transform.m00 ?? 1);
  const b = round2(transform.m10 ?? 0);
  const c = round2(transform.m01 ?? 0);
  const d = round2(transform.m11 ?? 1);
  if (Math.abs(a - 1) < 0.005 && Math.abs(b) < 0.005 && Math.abs(c) < 0.005 && Math.abs(d - 1) < 0.005) {
    return undefined;
  }
  return [a, b, c, d];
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

function scaleNodeSubtree(node: NormalizedNode, sx: number, sy: number, uniformScale?: number | null): void {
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
    if (child.svgPaths && uniformScale && Math.abs(uniformScale - 1) > 0.005) {
      for (const p of child.svgPaths) {
        if (p.vectorEffect === "non-scaling-stroke" && p.strokeWidth) {
          p.strokeWidth = round2(p.strokeWidth * uniformScale);
        }
      }
    }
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
    scaleNodeSubtree(child, sx, sy, uniformScale);
  }
}

export interface ParseFigOptions {
  imagesOutputDir?: string;
  extractImages?: boolean;
  maxDepth?: number;
}

/**
 * Load a .fig file and return the raw openfig-core document (nodeMap / childrenMap / blobs) without normalizing.
 * Use this when you need every node as stored in the file: hidden nodes, untouched transforms,
 * and INSTANCE nodes with their symbol references and override data.
 */
export function loadFigDocument(figPath: string): FigDocument {
  return parseFig(new Uint8Array(readFileSync(figPath)));
}

export { nodeId };
export type { FigDocument, FigNode };

export function parseFigFile(figPath: string, options: ParseFigOptions = {}): ParsedFigDocument {
  const doc = loadFigDocument(figPath);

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
    overrides?: ScopedOverride[],
    idPrefix?: string,
  ): NormalizedNode | null {
    const rawId = nodeId(figNode);
    if (!rawId) return null;
    const overrideKey = guidToString(
      (figNode as unknown as { overrideKey?: { sessionID: number; localID: number } }).overrideKey,
    );
    const directOverride = resolveDirectOverride(overrides, rawId, overrideKey);
    const effectiveVisible =
      directOverride?.visible !== undefined ? directOverride.visible : figNode.visible !== false;
    if (!effectiveVisible) return null;

    const effectiveId = idPrefix ? `${idPrefix}/${rawId}` : rawId;
    const symbolId =
      figNode.type === "INSTANCE"
        ? directOverride?.overriddenSymbolId ?? guidToString(figNode.symbolData?.symbolID)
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

    const rawRecord = figNode as unknown as Record<string, unknown>;
    const hasDirectFillOverride =
      directOverride?.fillPaints !== undefined || directOverride?.styleIdForFill !== undefined;
    const effectiveFillPaints = hasDirectFillOverride
      ? resolveStylePaints(doc, directOverride?.styleIdForFill, directOverride?.fillPaints) ??
        resolveStylePaints(doc, rawRecord.styleIdForFill, figNode.fillPaints)
      : resolveStylePaints(doc, rawRecord.styleIdForFill, figNode.fillPaints);

    const hasDirectStrokeOverride =
      directOverride?.strokePaints !== undefined || directOverride?.styleIdForStrokeFill !== undefined;
    const effectiveStrokePaints = hasDirectStrokeOverride
      ? resolveStylePaints(doc, directOverride?.styleIdForStrokeFill, directOverride?.strokePaints) ??
        resolveStylePaints(doc, rawRecord.styleIdForStrokeFill, figNode.strokePaints)
      : resolveStylePaints(doc, rawRecord.styleIdForStrokeFill, figNode.strokePaints);

    const textStyleRef = directOverride?.styleIdForText ?? rawRecord.styleIdForText;
    const textStyleGuid = guidToString(
      (textStyleRef as { guid?: { sessionID: number; localID: number } } | undefined)?.guid,
    );
    const textStyleNode = textStyleGuid ? doc.nodeMap.get(textStyleGuid) : undefined;

    const mergedTextData = directOverride?.textData
      ? {
          ...(figNode.textData ?? {}),
          ...directOverride.textData,
        }
      : figNode.textData;

    const hasNodeOverrides =
      effectiveFillPaints !== figNode.fillPaints ||
      effectiveStrokePaints !== figNode.strokePaints ||
      mergedTextData !== figNode.textData ||
      directOverride?.fontName !== undefined ||
      directOverride?.fontSize !== undefined ||
      directOverride?.lineHeight !== undefined ||
      directOverride?.letterSpacing !== undefined ||
      directOverride?.textAlignHorizontal !== undefined ||
      directOverride?.leadingTrim !== undefined ||
      directOverride?.strokeWeight !== undefined ||
      directOverride?.strokeCap !== undefined ||
      directOverride?.strokeJoin !== undefined ||
      Boolean(textStyleNode?.fontName);

    const effectiveFigNode: FigNode = hasNodeOverrides
      ? ({
          ...figNode,
          fillPaints: effectiveFillPaints,
          strokePaints: effectiveStrokePaints,
          textData: mergedTextData,
          fontName: directOverride?.fontName ?? textStyleNode?.fontName ?? figNode.fontName,
          fontSize: directOverride?.fontSize ?? textStyleNode?.fontSize ?? figNode.fontSize,
          lineHeight: directOverride?.lineHeight ?? textStyleNode?.lineHeight ?? figNode.lineHeight,
          letterSpacing: directOverride?.letterSpacing ?? textStyleNode?.letterSpacing ?? figNode.letterSpacing,
          textAlignHorizontal: directOverride?.textAlignHorizontal ?? figNode.textAlignHorizontal,
          leadingTrim: directOverride?.leadingTrim ?? rawRecord.leadingTrim,
          strokeWeight: directOverride?.strokeWeight ?? figNode.strokeWeight,
          strokeCap: directOverride?.strokeCap ?? rawRecord.strokeCap,
          strokeJoin: directOverride?.strokeJoin ?? rawRecord.strokeJoin,
        } as FigNode)
      : figNode;

    const rawWidth = round2(effectiveFigNode.size?.x ?? 0);
    const rawHeight = round2(effectiveFigNode.size?.y ?? 0);
    const rawRotation = extractRotationDeg(effectiveFigNode.transform);
    const isVerticalRotatedLine =
      effectiveFigNode.type === "LINE" &&
      rawWidth > 0 &&
      rawHeight <= 1 &&
      rawRotation !== undefined &&
      Math.abs(Math.abs(rawRotation) - 90) <= 5;

    const strokeW =
      typeof effectiveFigNode.strokeWeight === "number" && effectiveFigNode.strokeWeight > 0
        ? round2(effectiveFigNode.strokeWeight)
        : 1;
    const width = isVerticalRotatedLine ? strokeW : rawWidth;
    const height = isVerticalRotatedLine ? rawWidth : rawHeight;
    const rotation = isVerticalRotatedLine ? undefined : rawRotation;
    const transformMatrix = isVerticalRotatedLine ? undefined : extractLinearTransform(effectiveFigNode.transform);
    const imageRef = extractImageRef(effectiveFillPaints, imageFiles);
    const svgPaths = isVerticalRotatedLine
      ? (() => {
          const stroke = extractSolidColor(effectiveStrokePaints) ?? extractSolidColor(effectiveFillPaints);
          return stroke
            ? [{ d: `M ${round2(strokeW / 2)} 0 L ${round2(strokeW / 2)} ${rawWidth}`, stroke, strokeWidth: strokeW }]
            : undefined;
        })()
      : !imageRef
        ? extractSvgPaths(doc, effectiveFigNode, directOverride?.strokeWeight !== undefined)
        : undefined;
    const isVector = Boolean(svgPaths);

    const backgroundColor =
      effectiveFigNode.type !== "TEXT" && !imageRef && !isVector ? extractSolidColor(effectiveFillPaints) : undefined;
    const backgroundGradient =
      effectiveFigNode.type !== "TEXT" && !imageRef && !isVector && !backgroundColor
        ? extractLinearGradient(effectiveFillPaints, width, height)
        : undefined;
    const { borderColor, borderWidth, borderSides } = extractBorderInfo(effectiveFigNode, isVector);

    const overriddenText = directOverride?.text;
    const rawText = overriddenText ?? effectiveFigNode.textData?.characters;
    const isComponentSet =
      effectiveFigNode.type === "FRAME" &&
      (effectiveFigNode as unknown as { isStateGroup?: boolean }).isStateGroup === true;
    const isGroup =
      effectiveFigNode.type === "FRAME" &&
      !isComponentSet &&
      (effectiveFigNode as unknown as { resizeToFit?: boolean }).resizeToFit === true;

    const normalized: NormalizedNode = {
      id: effectiveId,
      name: effectiveFigNode.name || effectiveFigNode.type,
      type: isComponentSet ? "COMPONENT_SET" : isGroup ? "GROUP" : effectiveFigNode.type,
      visible: effectiveVisible,
      x: round2(effectiveFigNode.transform?.m02 ?? 0),
      y: round2(effectiveFigNode.transform?.m12 ?? 0),
      width,
      height,
      rotation,
      transformMatrix,
      opacity:
        typeof effectiveFigNode.opacity === "number" && effectiveFigNode.opacity < 0.999
          ? round2(effectiveFigNode.opacity)
          : undefined,
      // Figma GROUPs (FRAME with resizeToFit: true) never clip content even when frameMaskDisabled is false
      clipsContent:
        effectiveFigNode.type === "FRAME" && !isGroup && effectiveFigNode.frameMaskDisabled === false
          ? true
          : undefined,
      symbolId,
      autoLayout: extractAutoLayout(effectiveFigNode),
      flexGrow:
        typeof effectiveFigNode.stackChildPrimaryGrow === "number" && effectiveFigNode.stackChildPrimaryGrow > 0
          ? effectiveFigNode.stackChildPrimaryGrow
          : undefined,
      alignSelf: typeof effectiveFigNode.stackChildAlignSelf === "string" ? effectiveFigNode.stackChildAlignSelf : undefined,
      layoutPositioning:
        typeof effectiveFigNode.stackPositioning === "string" ? effectiveFigNode.stackPositioning : undefined,
      backgroundColor,
      backgroundGradient,
      borderColor,
      borderWidth,
      borderSides,
      borderRadius: !isVector ? extractBorderRadius(effectiveFigNode) : undefined,
      shadows: extractShadows(effectiveFigNode),
      image: imageRef,
      svgPaths,
      svgViewBox: svgPaths ? { w: width, h: height } : undefined,
      text: typeof rawText === "string" ? rawText : undefined,
      textStyle: extractTextStyle(doc, effectiveFigNode, overriddenText, {
        hasNodeFillOverride: hasDirectFillOverride,
        hasTextStyleOverride: Boolean(directOverride?.textData?.styleOverrideTable),
      }),
      children: [],
    };

    // BOOLEAN_OPERATION already renders its combined vector geometry; skip its raw source child vectors
    const skipBooleanChildren = effectiveFigNode.type === "BOOLEAN_OPERATION" && Boolean(svgPaths);

    if (depth < maxDepth && !skipBooleanChildren) {
      let childFigNodes = getSortedChildren(doc, rawId, Boolean(overrides && overrides.length > 0));
      let nextOverrides = overrides;
      let nextPrefix = idPrefix;
      let nextVisited = visitedSymbols;
      let scaleRatio: { x: number; y: number; uniformScale?: number | null } | null = null;

      // Resolve INSTANCE children from referenced SYMBOL when inline children are absent
      if (childFigNodes.length === 0 && symbolId && !visitedSymbols.has(symbolId)) {
        const symbolNode = doc.nodeMap.get(symbolId);
        if (symbolNode && symbolNode.phase !== "REMOVED") {
          nextOverrides = scopeOverridesForNestedInstance(
            overrides,
            rawId,
            overrideKey,
            extractOverrideEntries(figNode),
          );
          childFigNodes = getSortedChildren(doc, symbolId, nextOverrides.length > 0);
          nextPrefix = effectiveId;
          nextVisited = new Set(visitedSymbols);
          nextVisited.add(symbolId);

          if (!normalized.autoLayout) {
            normalized.autoLayout = extractAutoLayout(symbolNode);
          }
          if (!normalized.backgroundColor && !normalized.backgroundGradient && !normalized.image) {
            const symFills = resolveStylePaints(
              doc,
              (symbolNode as unknown as Record<string, unknown>).styleIdForFill,
              symbolNode.fillPaints,
            );
            normalized.backgroundColor = extractSolidColor(symFills);
            if (!normalized.backgroundColor) {
              normalized.backgroundGradient = extractLinearGradient(symFills, width, height);
            }
          }
          if (!normalized.borderRadius) {
            normalized.borderRadius = extractBorderRadius(symbolNode);
          }
          if (!normalized.borderColor) {
            const symBorder = extractBorderInfo(symbolNode, false);
            if (symBorder.borderColor) {
              normalized.borderColor = symBorder.borderColor;
              normalized.borderWidth = symBorder.borderWidth;
              normalized.borderSides = symBorder.borderSides;
            }
          }

          const symW = symbolNode.size?.x ?? 0;
          const symH = symbolNode.size?.y ?? 0;
          const uniform = typeof figNode.symbolData?.uniformScaleFactor === "number"
            ? figNode.symbolData.uniformScaleFactor
            : null;
          if (!normalized.autoLayout && symW > 0 && symH > 0 && width > 0 && height > 0) {
            const rx = width / symW;
            const ry = height / symH;
            if (Math.abs(rx - 1) > 0.02 || Math.abs(ry - 1) > 0.02) {
              scaleRatio = { x: rx, y: ry, uniformScale: uniform };
            }
          } else if (uniform && Math.abs(uniform - 1) > 0.005) {
            scaleRatio = { x: uniform, y: uniform, uniformScale: uniform };
          }
        }
      } else if (overrides && overrides.length > 0) {
        const peeled: ScopedOverride[] = [];
        for (const ov of overrides) {
          if (ov.path.length >= 2 && (ov.path[0] === rawId || (overrideKey && ov.path[0] === overrideKey))) {
            peeled.push({ ...ov, path: ov.path.slice(1) });
          }
        }
        if (peeled.length > 0) {
          nextOverrides = [...overrides, ...peeled];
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

      // Auto-layout children render in visual reading order (wrap flips primary/secondary sort axes).
      // Preserve Figma's exact layer stacking order via zIndex whenever ABSOLUTE children coexist with flow children.
      if (normalized.autoLayout && normalized.children.length > 1) {
        const hasAbs = normalized.children.some((c) => c.layoutPositioning === "ABSOLUTE");
        if (hasAbs) {
          const reverseZ = (effectiveFigNode as unknown as { stackReverseZIndex?: boolean }).stackReverseZIndex === true;
          const total = normalized.children.length;
          normalized.children.forEach((c, idx) => {
            c.zIndex = reverseZ ? total - idx : idx + 1;
          });
        }

        const compareFlow =
          normalized.autoLayout.mode === "VERTICAL"
            ? normalized.autoLayout.wrap
              ? (a: NormalizedNode, b: NormalizedNode) => Math.round(a.x) - Math.round(b.x) || a.y - b.y
              : (a: NormalizedNode, b: NormalizedNode) => a.y - b.y || a.x - b.x
            : normalized.autoLayout.mode === "HORIZONTAL"
              ? normalized.autoLayout.wrap
                ? (a: NormalizedNode, b: NormalizedNode) => Math.round(a.y) - Math.round(b.y) || a.x - b.x
                : (a: NormalizedNode, b: NormalizedNode) => a.x - b.x || a.y - b.y
              : null;

        if (compareFlow) {
          if (hasAbs) {
            const flowSorted = normalized.children
              .filter((c) => c.layoutPositioning !== "ABSOLUTE")
              .sort(compareFlow);
            let fi = 0;
            normalized.children = normalized.children.map((c) =>
              c.layoutPositioning === "ABSOLUTE" ? c : flowSorted[fi++],
            );
          } else {
            normalized.children.sort(compareFlow);
          }
        }
      }

      if (scaleRatio) {
        scaleNodeSubtree(normalized, scaleRatio.x, scaleRatio.y, scaleRatio.uniformScale);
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
