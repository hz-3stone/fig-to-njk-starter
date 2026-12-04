export type SemanticTag =
  | "div"
  | "header"
  | "footer"
  | "main"
  | "section"
  | "article"
  | "aside"
  | "nav"
  | "ul"
  | "ol"
  | "li"
  | "figure"
  | "p"
  | "span"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "a"
  | "button";

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface NormalizedPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface NormalizedAutoLayout {
  mode: "HORIZONTAL" | "VERTICAL" | "GRID";
  gap: number;
  counterGap?: number;
  wrap: boolean;
  padding: NormalizedPadding;
  primaryAlign?: string;
  counterAlign?: string;
  primarySizing?: string;
  counterSizing?: string;
}

export interface NormalizedTextStyle {
  fontFamily?: string;
  fontStyle?: string;
  fontWeight?: number;
  fontSize?: number;
  lineHeight?: string;
  letterSpacing?: string;
  textAlign?: "left" | "center" | "right" | "justify";
  color?: string;
  autoResize?: string;
  isSingleLine?: boolean;
  leadingTrim?: string;
  listType?: "UNORDERED_LIST" | "ORDERED_LIST";
}

export interface NormalizedShadow {
  inset: boolean;
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
}

export interface NormalizedImageRef {
  hash: string;
  filename: string;
  scaleMode?: string;
  isVideoPoster?: boolean;
  opacity?: number;
}

export interface NormalizedSvgPath {
  d: string;
  fill?: string;
  fillRule?: "evenodd" | "nonzero";
  stroke?: string;
  strokeWidth?: number;
  strokeLinecap?: string;
  strokeLinejoin?: string;
  vectorEffect?: "non-scaling-stroke";
}

export interface NormalizedMaskClip {
  paths: string[];
  matrix: [number, number, number, number, number, number];
}

export interface NormalizedBorderSides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface NormalizedNode {
  id: string;
  name: string;
  type: string;
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  transformMatrix?: [number, number, number, number];
  opacity?: number;
  clipsContent?: boolean;
  maskClip?: NormalizedMaskClip;
  symbolId?: string;
  autoLayout?: NormalizedAutoLayout;
  flexGrow?: number;
  alignSelf?: string;
  layoutPositioning?: string;
  zIndex?: number;
  backgroundColor?: string;
  backgroundGradient?: string;
  borderColor?: string;
  borderWidth?: number;
  borderSides?: NormalizedBorderSides;
  borderRadius?: string;
  shadows?: NormalizedShadow[];
  image?: NormalizedImageRef;
  svgPaths?: NormalizedSvgPath[];
  svgViewBox?: { w: number; h: number };
  text?: string;
  textStyle?: NormalizedTextStyle;
  children: NormalizedNode[];
}

export interface NormalizedCanvas {
  id: string;
  name: string;
  children: NormalizedNode[];
}

export interface SymbolSummary {
  id: string;
  name: string;
  width: number;
  height: number;
  usageCount: number;
  usedInCanvases: string[];
}

export interface ParsedFigDocument {
  sourceFile: string;
  parsedAt: string;
  header: {
    prelude: string;
    version: number;
  };
  totalNodeCount: number;
  imageCount: number;
  imageFiles: Record<string, string>;
  canvases: NormalizedCanvas[];
  symbols: SymbolSummary[];
  nodeIndex: Record<string, NormalizedNode>;
}

/**
 * Lightweight node representation emitted to tmp/canvas-tree.json for AI agents.
 */
export interface LightweightNode {
  id: string;
  name: string;
  type: string;
  bounds: { x: number; y: number; w: number; h: number };
  layout?: "HORIZONTAL" | "VERTICAL" | "GRID";
  symbolId?: string;
  textPreview?: string;
  hasImage?: boolean;
  childCount: number;
  omittedVectorCount?: number;
  children?: LightweightNode[];
}

export interface LightweightCanvasTree {
  sourceFile: string;
  parsedAt: string;
  stats: {
    totalNodes: number;
    canvasCount: number;
    imageCount: number;
    symbolCount: number;
  };
  symbols: SymbolSummary[];
  canvases: Array<{
    id: string;
    name: string;
    childCount: number;
    children: LightweightNode[];
  }>;
}

/**
 * Schema for config/fig-mapping.json
 */
export interface IncludeMapping {
  id: string;
  name: string;
  file: string;
  nodeId: string;
  tag?: SemanticTag;
  role?: string;
  matchBySymbolId?: string;
  ignoreNodeIds?: string[];
}

export interface LoopFieldMapping {
  nodeId: string;
  field: string;
  type?: "text" | "image" | "href";
}

export interface LoopMapping {
  nodeId: string;
  collection: string;
  itemVar?: string;
  itemTemplateNodeId?: string;
  tag?: SemanticTag;
  itemTag?: SemanticTag;
  fields?: LoopFieldMapping[];
}

export interface NodeIncludeReplacement {
  nodeId: string;
  include: string;
}

export interface PageMapping {
  id: string;
  slug: string;
  outputFile?: string;
  title: string;
  description?: string;
  nodeId: string;
  layout?: string;
  replaceNodes?: NodeIncludeReplacement[];
  loops?: LoopMapping[];
  ignoreNodeIds?: string[];
}

export interface FigMappingConfig {
  version: string;
  site: {
    title: string;
    lang?: string;
    description?: string;
    baseLayout?: string;
  };
  source?: {
    figFile?: string;
    canvasId?: string;
    canvasName?: string;
  };
  includes: IncludeMapping[];
  pages: PageMapping[];
  semanticTags?: Record<string, SemanticTag>;
  variables?: Record<string, string>;
  links?: Record<string, string>;
}
