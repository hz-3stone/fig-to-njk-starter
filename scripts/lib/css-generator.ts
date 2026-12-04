import type { NormalizedNode } from "./types.js";

export function toSafeClassId(nodeId: string): string {
  return `fig-n-${nodeId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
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

export class CssCollector {
  private readonly rules = new Map<string, string[]>();

  public addNodeRule(node: NormalizedNode, options?: { isPageRoot?: boolean; isIncludeRoot?: boolean }): string {
    const className = toSafeClassId(node.id);
    if (this.rules.has(className)) {
      return className;
    }

    const decls: string[] = [];

    if (options?.isPageRoot) {
      if (node.width > 0) {
        decls.push(`max-width: ${node.width}px;`);
      }
      decls.push("width: 100%;");
      decls.push("margin-inline: auto;");
    } else if (options?.isIncludeRoot) {
      decls.push("width: 100%;");
      if (node.width > 0) {
        decls.push(`max-width: ${node.width}px;`);
        decls.push("margin-inline: auto;");
      }
    }

    if (node.autoLayout) {
      const al = node.autoLayout;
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
      const pad = formatPadding(al.padding);
      if (pad) {
        decls.push(`padding: ${pad};`);
      }
      const jc = mapPrimaryAlign(al.primaryAlign);
      if (jc) {
        decls.push(`justify-content: ${jc};`);
      }
      const ai = mapCounterAlign(al.counterAlign);
      if (ai) {
        decls.push(`align-items: ${ai};`);
      }
    } else if (node.children.length > 0 && node.type !== "TEXT") {
      decls.push("display: flex;");
      decls.push("flex-direction: column;");
    }

    if (!options?.isPageRoot && !options?.isIncludeRoot && node.type !== "TEXT") {
      if (node.image && node.width > 0 && node.height > 0) {
        decls.push(`max-width: ${node.width}px;`);
        decls.push("width: 100%;");
        decls.push(`aspect-ratio: ${Math.round(node.width)} / ${Math.round(node.height)};`);
      } else if (node.width > 0 && node.autoLayout?.primarySizing === "FIXED") {
        decls.push(`max-width: ${node.width}px;`);
        decls.push("width: 100%;");
      }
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
