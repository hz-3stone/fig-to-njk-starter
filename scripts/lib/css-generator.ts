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

export interface NodeCssOptions {
  isPageRoot?: boolean;
  isIncludeRoot?: boolean;
  parentMode?: ParentLayoutMode;
  hasAbsoluteChildren?: boolean;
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
      decls.push("position: absolute;");
      decls.push(`left: ${node.x}px;`);
      decls.push(`top: ${node.y}px;`);
    }

    // 2. Own layout container behavior
    if (node.autoLayout) {
      const al = node.autoLayout;
      if (options.hasAbsoluteChildren) {
        decls.push("position: relative;");
      }
      if (al.mode === "GRID") {
        decls.push("display: grid;");
      } else {
        decls.push("display: flex;");
        decls.push(`flex-direction: ${al.mode === "HORIZONTAL" ? "row" : "column"};`);
      }
      if (al.wrap) {
        decls.push("flex-wrap: wrap;");
      }
      if (al.gap > 0) {
        decls.push(`gap: ${al.gap}px;`);
      }
      const effPad = { ...al.padding };
      // When a single child fills the container edge-to-edge in Figma, container padding does not offset it
      if (node.children.length === 1) {
        const only = node.children[0];
        if (al.mode === "HORIZONTAL" && only.x <= 1 && only.width >= node.width - 1 && node.width > 0) {
          effPad.left = 0;
          effPad.right = 0;
        }
        if (al.mode === "VERTICAL" && only.y <= 1 && only.height >= node.height - 1 && node.height > 0) {
          effPad.top = 0;
          effPad.bottom = 0;
        }
      }
      const pad = formatPadding(effPad);
      if (pad) {
        decls.push(`padding: ${pad};`);
      }
      const jc =
        al.primaryAlign === "SPACE_EVENLY" && node.children.length === 1
          ? "center"
          : mapPrimaryAlign(al.primaryAlign);
      if (jc) {
        decls.push(`justify-content: ${jc};`);
      }
      const ai = mapCounterAlign(al.counterAlign);
      if (ai) {
        decls.push(`align-items: ${ai};`);
      }
    } else if (!options.isPageRoot && !options.isIncludeRoot && node.children.length > 0 && node.type !== "TEXT") {
      // Non-auto-layout container establishes a coordinate context for absolute children
      if (!isAbsoluteInParent) {
        decls.push("position: relative;");
      }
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
        if (autoResize === "WIDTH_AND_HEIGHT") {
          decls.push("white-space: nowrap;");
          decls.push("flex-shrink: 0;");
        } else if (isAbsoluteInParent) {
          if (node.width > 0) decls.push(`width: ${node.width}px;`);
        } else if (!node.flexGrow && node.width > 0) {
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

        if (isAbsoluteInParent) {
          if (node.width > 0 && !hugW) decls.push(`width: ${node.width}px;`);
          if (node.height > 0 && !hugH) decls.push(`height: ${node.height}px;`);
        } else {
          if (!hugW && !node.flexGrow && node.alignSelf !== "STRETCH" && node.width > 0) {
            if (node.width >= 900) {
              decls.push("width: 100%;");
              decls.push(`max-width: ${node.width}px;`);
            } else {
              decls.push(`width: ${node.width}px;`);
              decls.push("flex-shrink: 0;");
            }
          }
          if (!hugH && node.height > 0) {
            decls.push(`height: ${node.height}px;`);
          }
        }
      } else {
        // Freeform frame, rectangle, image, or group
        if (node.width > 0) {
          if (!isAbsoluteInParent && node.width >= 900) {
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
    if (node.rotation) {
      decls.push(`transform: rotate(${node.rotation}deg);`);
      decls.push("transform-origin: top left;");
    }

    if (node.backgroundColor) {
      decls.push(`background-color: ${node.backgroundColor};`);
    } else if (node.backgroundGradient) {
      decls.push(`background-image: ${node.backgroundGradient};`);
    }

    if (node.borderColor && node.borderWidth) {
      decls.push(`border: ${node.borderWidth}px solid ${node.borderColor};`);
    }

    if (node.borderRadius) {
      decls.push(`border-radius: ${node.borderRadius};`);
    }

    if (node.clipsContent) {
      decls.push("overflow: hidden;");
    }

    if (node.maskClip) {
      const clipId = `fig-clip-${node.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
      decls.push(`clip-path: url(#${clipId});`);
    }

    if (typeof node.opacity === "number") {
      decls.push(`opacity: ${node.opacity};`);
    }

    if (node.shadows && node.shadows.length > 0) {
      const value = node.shadows
        .map((s) => `${s.inset ? "inset " : ""}${s.x}px ${s.y}px ${s.blur}px ${s.spread}px ${s.color}`)
        .join(", ");
      decls.push(`box-shadow: ${value};`);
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

.fig-site-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 20px;
  background-color: #f5f5f5;
  border-bottom: 1px solid #e0e0e0;
  font-size: 14px;
}

.fig-site-nav a:hover {
  text-decoration: underline;
}
`;
