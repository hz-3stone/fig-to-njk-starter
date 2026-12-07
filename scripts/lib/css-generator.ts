import type { NormalizedNode } from "./types.js";

export type ParentLayoutMode = "root" | "auto-h" | "auto-v" | "freeform";

export function toSafeClassId(nodeId: string): string {
  return `fig-n-${nodeId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function isHugSizing(sizing?: string): boolean {
  return Boolean(sizing && sizing.startsWith("RESIZE_TO_FIT"));
}

function mapPrimaryAlign(align?: string): string | undefined {
  switch (align) {
    case "MIN":
      return "flex-start";
    case "CENTER":
      return "center";
    case "MAX":
      return "flex-end";
    case "SPACE_EVENLY":
    case "SPACE_BETWEEN":
      return "space-between";
    default:
      return undefined;
  }
}

function mapCounterAlign(align?: string): string | undefined {
  switch (align) {
    case "MIN":
      return "flex-start";
    case "CENTER":
      return "center";
    case "MAX":
      return "flex-end";
    case "BASELINE":
      return "baseline";
    default:
      return undefined;
  }
}

function formatPadding(p: { top: number; right: number; bottom: number; left: number }): string | undefined {
  if (p.top === 0 && p.right === 0 && p.bottom === 0 && p.left === 0) return undefined;
  if (p.top === p.right && p.right === p.bottom && p.bottom === p.left) {
    return `${p.top}px`;
  }
  if (p.top === p.bottom && p.left === p.right) {
    return `${p.top}px ${p.right}px`;
  }
  return `${p.top}px ${p.right}px ${p.bottom}px ${p.left}px`;
}

function hasTightTrimmedTextChild(node: NormalizedNode): boolean {
  if (node.height <= 0 || node.children.length === 0) return false;
  let hasTrimText = false;
  for (const child of node.children) {
    if (child.image || child.maskClip) return false;
    if (child.width > node.width + 2) return false;
    if (
      child.type === "TEXT" &&
      child.textStyle?.leadingTrim === "CAP_HEIGHT" &&
      (child.textStyle.fontSize ?? 0) > node.height * 0.9
    ) {
      hasTrimText = true;
    }
  }
  return hasTrimText;
}

export interface NodeCssOptions {
  isPageRoot?: boolean;
  isIncludeRoot?: boolean;
  parentMode?: ParentLayoutMode;
  hasAbsoluteChildren?: boolean;
  parentBorderOffset?: { top: number; left: number };
}

export class CssCollector {
  private readonly rules = new Map<string, string[]>();

  public addSlotRule(node: NormalizedNode, parentMode: ParentLayoutMode): string {
    const className = `fig-slot-${node.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
    if (this.rules.has(className)) return className;

    const decls: string[] = [];
    if (parentMode === "freeform" || node.layoutPositioning === "ABSOLUTE") {
      decls.push("position: absolute;");
      decls.push(`left: ${node.x}px;`);
      decls.push(`top: ${node.y}px;`);
      if (node.width > 0) decls.push(`width: ${node.width}px;`);
      if (node.height > 0) decls.push(`height: ${node.height}px;`);
    }
    if (decls.length > 0) {
      this.rules.set(className, decls);
    }
    return className;
  }

  public addNodeRule(node: NormalizedNode, options: NodeCssOptions = {}): string {
    const className = toSafeClassId(node.id);
    if (this.rules.has(className)) {
      return className;
    }

    const parentMode = options.parentMode ?? "root";
    const decls: string[] = [];
    const isAbsoluteInParent =
      !options.isPageRoot &&
      !options.isIncludeRoot &&
      (parentMode === "freeform" || node.layoutPositioning === "ABSOLUTE");

    // 1. Positioning inside parent
    if (options.isPageRoot) {
      if (node.width > 0) {
        decls.push(`width: ${node.width}px;`);
        decls.push("max-width: 100%;");
      } else {
        decls.push("width: 100%;");
      }
      decls.push("margin-inline: auto;");
      decls.push("overflow-x: clip;");
      if (!node.autoLayout) {
        decls.push("position: relative;");
        if (node.height > 0) {
          decls.push(`min-height: ${node.height}px;`);
        }
      }
    } else if (options.isIncludeRoot) {
      decls.push("width: 100%;");
      if (node.width > 0) {
        decls.push(`max-width: ${node.width}px;`);
        decls.push("margin-inline: auto;");
      }
      if (!node.autoLayout) {
        decls.push("position: relative;");
        if (node.height > 0) {
          decls.push(`height: ${node.height}px;`);
        }
      } else if (node.height > 0 && !isHugSizing(node.autoLayout.mode === "VERTICAL" ? node.autoLayout.primarySizing : node.autoLayout.counterSizing)) {
        decls.push(`height: ${node.height}px;`);
      }
    } else if (isAbsoluteInParent) {
      const offL = options.parentBorderOffset?.left ?? 0;
      const offT = options.parentBorderOffset?.top ?? 0;
      const adjLeft = Math.round((node.x - offL) * 100) / 100;
      const adjTop = Math.round((node.y - offT) * 100) / 100;
      decls.push("position: absolute;");
      decls.push(`left: ${adjLeft}px;`);
      decls.push(`top: ${adjTop}px;`);
      if (typeof node.zIndex === "number") {
        decls.push(`z-index: ${node.zIndex};`);
      }
    }

    // 2. Own layout container behavior
    if (node.autoLayout) {
      const al = node.autoLayout;
      if (options.hasAbsoluteChildren) {
        if (!isAbsoluteInParent) {
          decls.push("position: relative;");
        }
        decls.push("isolation: isolate;");
      } else if (!isAbsoluteInParent && typeof node.zIndex === "number") {
        decls.push("position: relative;");
      }
      if (!isAbsoluteInParent && typeof node.zIndex === "number") {
        decls.push(`z-index: ${node.zIndex};`);
      }
      if (al.mode === "GRID") {
        decls.push("display: grid;");
      } else {
        decls.push("display: flex;");
        decls.push(`flex-direction: ${al.mode === "HORIZONTAL" ? "row" : "column"};`);
      }
      if (al.wrap) {
        decls.push("flex-wrap: wrap;");
        decls.push("align-content: flex-start;");
      }
      const isSpaceBetween = al.primaryAlign === "SPACE_EVENLY" || al.primaryAlign === "SPACE_BETWEEN";
      // In Figma, Auto (space-between) ignores stale stackSpacing values and distributes free space
      if (al.wrap) {
        const mainGap = isSpaceBetween ? 0 : al.gap;
        const crossGap = al.counterGap ?? mainGap;
        const rowGap = al.mode === "HORIZONTAL" ? crossGap : mainGap;
        const colGap = al.mode === "HORIZONTAL" ? mainGap : crossGap;
        if (rowGap > 0 || colGap > 0) {
          decls.push(rowGap === colGap ? `gap: ${rowGap}px;` : `gap: ${rowGap}px ${colGap}px;`);
        }
      } else if (al.gap > 0 && !isSpaceBetween) {
        decls.push(`gap: ${al.gap}px;`);
      }
      const effPad = { ...al.padding };
      // When a single child fills the container edge-to-edge in Figma, container padding does not offset it
      if (node.children.length === 1) {
        const only = node.children[0];
        if (only.x <= 1 && only.width >= node.width - 1 && node.width > 0) {
          effPad.left = 0;
          effPad.right = 0;
        }
        if (only.y <= 1 && only.height >= node.height - 1 && node.height > 0) {
          effPad.top = 0;
          effPad.bottom = 0;
        }
      }
      // Figma draws INSIDE strokes within the box edge without adding to padding; compensate for CSS border-box
      if (node.borderColor) {
        const bt = node.borderSides ? node.borderSides.top : (node.borderWidth ?? 0);
        const br = node.borderSides ? node.borderSides.right : (node.borderWidth ?? 0);
        const bb = node.borderSides ? node.borderSides.bottom : (node.borderWidth ?? 0);
        const bl = node.borderSides ? node.borderSides.left : (node.borderWidth ?? 0);
        if (bt > 0 && effPad.top >= bt) effPad.top = Math.round((effPad.top - bt) * 100) / 100;
        if (br > 0 && effPad.right >= br) effPad.right = Math.round((effPad.right - br) * 100) / 100;
        if (bb > 0 && effPad.bottom >= bb) effPad.bottom = Math.round((effPad.bottom - bb) * 100) / 100;
        if (bl > 0 && effPad.left >= bl) effPad.left = Math.round((effPad.left - bl) * 100) / 100;
      }
      const pad = formatPadding(effPad);
      if (pad) {
        decls.push(`padding: ${pad};`);
      }
      const jc =
        isSpaceBetween && node.children.length === 1
          ? "center"
          : mapPrimaryAlign(al.primaryAlign);
      if (jc) {
        decls.push(`justify-content: ${jc};`);
      }
      // In Figma, Auto Layout counter-axis defaults to MIN (flex-start), whereas CSS Flexbox defaults to stretch
      const ai = mapCounterAlign(al.counterAlign) ?? "flex-start";
      decls.push(`align-items: ${ai};`);
    } else if (!options.isPageRoot && !options.isIncludeRoot && node.children.length > 0 && node.type !== "TEXT") {
      // Non-auto-layout container establishes a coordinate context for absolute children
      if (!isAbsoluteInParent) {
        decls.push("position: relative;");
        if (typeof node.zIndex === "number") {
          decls.push(`z-index: ${node.zIndex};`);
        }
      }
    } else if (!options.isPageRoot && !options.isIncludeRoot && !isAbsoluteInParent && typeof node.zIndex === "number") {
      decls.push("position: relative;");
      decls.push(`z-index: ${node.zIndex};`);
    }

    // 3. Flex item sizing inside auto-layout parent
    if (!options.isPageRoot && !options.isIncludeRoot && !isAbsoluteInParent) {
      if (node.flexGrow && node.flexGrow > 0) {
        decls.push(`flex: ${node.flexGrow} 1 0%;`);
        decls.push("min-width: 0;");
      }
      if (node.alignSelf === "STRETCH") {
        decls.push("align-self: stretch;");
      }
    }

    // 4. Width & Height sizing
    if (!options.isPageRoot && !options.isIncludeRoot) {
      if (node.type === "TEXT") {
        const autoResize = node.textStyle?.autoResize;
        const isSingleLine = node.textStyle?.isSingleLine === true;
        if (autoResize === "WIDTH_AND_HEIGHT" || isSingleLine) {
          decls.push("white-space: nowrap;");
          decls.push("flex-shrink: 0;");
        } else if (isAbsoluteInParent) {
          if (node.width > 0) decls.push(`width: ${node.width}px;`);
        } else if (!node.flexGrow && node.alignSelf !== "STRETCH" && node.width > 0) {
          decls.push(`width: ${node.width}px;`);
          decls.push("max-width: 100%;");
          decls.push("flex-shrink: 0;");
        }
      } else if (node.svgPaths) {
        const svgW = Math.max(node.width, 1);
        const svgH = Math.max(node.height, node.borderWidth ?? 1);
        decls.push(`width: ${svgW}px;`);
        decls.push(`height: ${svgH}px;`);
        decls.push("flex-shrink: 0;");
        decls.push("overflow: visible;");
      } else if (node.autoLayout) {
        const isH = node.autoLayout.mode === "HORIZONTAL";
        const hugW = isH ? isHugSizing(node.autoLayout.primarySizing) : isHugSizing(node.autoLayout.counterSizing);
        const hugH = isH ? isHugSizing(node.autoLayout.counterSizing) : isHugSizing(node.autoLayout.primarySizing);
        const stretchedW = node.alignSelf === "STRETCH" && parentMode === "auto-v";
        const stretchedH = node.alignSelf === "STRETCH" && parentMode === "auto-h";

        if (isAbsoluteInParent) {
          if (node.width > 0 && !hugW) decls.push(`width: ${node.width}px;`);
          if (node.height > 0 && !hugH) decls.push(`height: ${node.height}px;`);
        } else {
          if (!hugW && !node.flexGrow && !stretchedW && node.width > 0) {
            if (node.width >= 900 && parentMode !== "auto-h") {
              decls.push("width: 100%;");
              decls.push(`max-width: ${node.width}px;`);
            } else {
              decls.push(`width: ${node.width}px;`);
              decls.push("flex-shrink: 0;");
            }
          }
          if (!hugH && !stretchedH && node.height > 0) {
            decls.push(`height: ${node.height}px;`);
          }
        }
      } else {
        // Freeform frame, rectangle, image, or group
        if (node.width > 0) {
          if (!isAbsoluteInParent && parentMode !== "auto-h" && node.width >= 900) {
            decls.push("width: 100%;");
            decls.push(`max-width: ${node.width}px;`);
          } else {
            decls.push(`width: ${node.width}px;`);
            if (!isAbsoluteInParent) decls.push("flex-shrink: 0;");
          }
        }
        if (node.height > 0) {
          decls.push(`height: ${node.height}px;`);
        }
      }
    }

    // 5. Visual styles
    // Flex flow children are positioned by their bounding box in Flexbox (not m02/m12),
    // so rotations/flips pivot around center and compensate for the rotated AABB delta
    // ((w' - w) / 2, (h' - h) / 2) via margin so Flexbox allocates the rotated footprint.
    const isFlexFlowChild = !isAbsoluteInParent && (parentMode === "auto-h" || parentMode === "auto-v");
    const boxW = node.svgPaths ? Math.max(node.width, 1) : node.width;
    const boxH = node.svgPaths ? Math.max(node.height, node.borderWidth ?? 1) : node.height;
    if (node.transformMatrix) {
      const [a, b, c, d] = node.transformMatrix;
      decls.push(`transform: matrix(${a}, ${b}, ${c}, ${d}, 0, 0);`);
      decls.push(isFlexFlowChild ? "transform-origin: center;" : "transform-origin: 0 0;");
      if (isFlexFlowChild && boxW > 0 && boxH > 0) {
        const rotW = Math.abs(a) * boxW + Math.abs(c) * boxH;
        const rotH = Math.abs(b) * boxW + Math.abs(d) * boxH;
        const dx = Math.round(((rotW - boxW) / 2) * 100) / 100;
        const dy = Math.round(((rotH - boxH) / 2) * 100) / 100;
        if (Math.abs(dx) >= 0.05 || Math.abs(dy) >= 0.05) {
          decls.push(`margin: ${dy}px ${dx}px;`);
        }
      }
    } else if (node.rotation) {
      decls.push(`transform: rotate(${node.rotation}deg);`);
      decls.push(isFlexFlowChild ? "transform-origin: center;" : "transform-origin: top left;");
      if (isFlexFlowChild && boxW > 0 && boxH > 0) {
        const rad = (node.rotation * Math.PI) / 180;
        const cos = Math.abs(Math.cos(rad));
        const sin = Math.abs(Math.sin(rad));
        const rotW = cos * boxW + sin * boxH;
        const rotH = sin * boxW + cos * boxH;
        const dx = Math.round(((rotW - boxW) / 2) * 100) / 100;
        const dy = Math.round(((rotH - boxH) / 2) * 100) / 100;
        if (Math.abs(dx) >= 0.05 || Math.abs(dy) >= 0.05) {
          decls.push(`margin: ${dy}px ${dx}px;`);
        }
      }
    }

    if (node.backgroundColor) {
      decls.push(`background-color: ${node.backgroundColor};`);
    } else if (node.backgroundGradient) {
      decls.push(`background-image: ${node.backgroundGradient};`);
    }

    if (node.borderColor && node.borderSides) {
      const { top, right, bottom, left } = node.borderSides;
      if (top > 0) decls.push(`border-top: ${top}px solid ${node.borderColor};`);
      if (right > 0) decls.push(`border-right: ${right}px solid ${node.borderColor};`);
      if (bottom > 0) decls.push(`border-bottom: ${bottom}px solid ${node.borderColor};`);
      if (left > 0) decls.push(`border-left: ${left}px solid ${node.borderColor};`);
    } else if (node.borderColor && node.borderWidth) {
      decls.push(`border: ${node.borderWidth}px solid ${node.borderColor};`);
    }

    if (node.borderRadius) {
      decls.push(`border-radius: ${node.borderRadius};`);
    }

    if (node.clipsContent && node.type !== "GROUP" && !hasTightTrimmedTextChild(node)) {
      decls.push("overflow: hidden;");
    }

    if (node.maskClip) {
      const clipId = `fig-clip-${node.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
      decls.push(`clip-path: url(#${clipId});`);
    }

    const effectiveOpacity =
      typeof node.opacity === "number" && typeof node.image?.opacity === "number"
        ? Math.round(node.opacity * node.image.opacity * 100) / 100
        : node.opacity ?? node.image?.opacity;

    if (typeof effectiveOpacity === "number" && effectiveOpacity < 0.999) {
      decls.push(`opacity: ${effectiveOpacity};`);
    }

    if (node.shadows && node.shadows.length > 0) {
      if (node.type === "TEXT") {
        const textShadows = node.shadows
          .filter((s) => !s.inset)
          .map((s) => `${s.x}px ${s.y}px ${s.blur}px ${s.color}`)
          .join(", ");
        if (textShadows) {
          decls.push(`text-shadow: ${textShadows};`);
        }
      } else {
        const value = node.shadows
          .map((s) => `${s.inset ? "inset " : ""}${s.x}px ${s.y}px ${s.blur}px ${s.spread}px ${s.color}`)
          .join(", ");
        decls.push(`box-shadow: ${value};`);
      }
    }

    if (node.type === "TEXT" && node.textStyle) {
      const ts = node.textStyle;
      if (ts.fontFamily) {
        decls.push(`font-family: "${ts.fontFamily.replace(/"/g, "")}", sans-serif;`);
      }
      if (ts.fontSize) {
        decls.push(`font-size: ${ts.fontSize}px;`);
      }
      if (ts.fontWeight) {
        decls.push(`font-weight: ${ts.fontWeight};`);
      }
      if (ts.lineHeight) {
        decls.push(`line-height: ${ts.lineHeight};`);
      }
      if (ts.leadingTrim === "CAP_HEIGHT") {
        decls.push("text-box-trim: trim-both;");
        decls.push("text-box-edge: cap alphabetic;");
      }
      if (ts.letterSpacing) {
        decls.push(`letter-spacing: ${ts.letterSpacing};`);
      }
      if (ts.textAlign) {
        decls.push(`text-align: ${ts.textAlign};`);
      }
      if (ts.color) {
        decls.push(`color: ${ts.color};`);
      }
    }

    if (decls.length > 0) {
      this.rules.set(className, decls);
    }

    return className;
  }

  public toCss(): string {
    const lines: string[] = [
      "/* Auto-generated deterministically from .fig by fig-to-njk-starter. Do not edit manually. */",
      "",
    ];
    const sorted = [...this.rules.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [className, decls] of sorted) {
      lines.push(`.${className} {`);
      for (const decl of decls) {
        lines.push(`  ${decl}`);
      }
      lines.push("}");
      lines.push("");
    }
    return lines.join("\n");
  }
}

export const RESET_CSS = `/* Base reset and responsive defaults */
*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  -webkit-text-size-adjust: 100%;
}

body {
  margin: 0;
  font-family: system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif;
  line-height: 1.6;
  color: #1a1a1a;
  background-color: #ffffff;
}

img {
  display: block;
  max-width: 100%;
  height: auto;
}

.fig-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.fig-img--contain {
  object-fit: contain;
}

.fig-svg {
  display: block;
}

.fig-clip-def {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

ul,
ol {
  margin: 0;
  padding: 0;
  list-style: none;
}

.fig-text-list {
  padding-left: 1.5em;
  list-style: disc;
}

.fig-text-list--ordered {
  list-style: decimal;
}

h1,
h2,
h3,
h4,
h5,
h6,
p,
figure {
  margin: 0;
}

a {
  color: inherit;
  text-decoration: none;
}

button {
  appearance: none;
  background: transparent;
  border: 0;
  padding: 0;
  margin: 0;
  font: inherit;
  color: inherit;
  text-align: inherit;
  cursor: pointer;
}

.fig-site-nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 12px 20px;
  background-color: #f5f5f5;
  border-bottom: 1px solid #e0e0e0;
  font-size: 14px;
}

.fig-site-nav__sep {
  color: #bdbdbd;
}

.fig-site-nav__label {
  font-weight: 700;
  font-size: 12px;
  padding: 2px 6px;
  border-radius: 4px;
  background-color: #e0e0e0;
  color: #333333;
}

.fig-site-nav a:hover {
  text-decoration: underline;
}
`;
