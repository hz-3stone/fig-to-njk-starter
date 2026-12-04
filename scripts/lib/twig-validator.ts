export interface TwigValidationError {
  file: string;
  line: number;
  message: string;
  snippet: string;
}

const ALLOWED_BLOCK_TAGS = new Set([
  "extends",
  "block",
  "endblock",
  "include",
  "for",
  "endfor",
  "if",
  "else",
  "endif",
]);

/**
 * Validates that a generated .njk template strictly adheres to the intersection of
 * Nunjucks and Twig (a-blog cms compatible) syntax:
 *   Allowed: {{ variable }}, {% extends %}, {% block %}, {% include %},
 *            {% for item in items %}, {% if %}, {% else %}, {% endif %}, {# comment #}
 *   Forbidden: filters (|), macros, set, call, async tags, imports, custom functions.
 */
export function validateTwigCompatibleNjk(file: string, content: string): TwigValidationError[] {
  const errors: TwigValidationError[] = [];
  const lines = content.split(/\r?\n/);

  lines.forEach((lineText, idx) => {
    const lineNum = idx + 1;

    // 1. Validate {% ... %} tags
    const tagRegex = /\{%-?\s*([\s\S]*?)\s*-?%\}/g;
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = tagRegex.exec(lineText)) !== null) {
      const inner = tagMatch[1].trim();
      const keyword = inner.split(/\s+/)[0] ?? "";
      if (!ALLOWED_BLOCK_TAGS.has(keyword)) {
        errors.push({
          file,
          line: lineNum,
          message: `Disallowed template tag "{% ${keyword} ... %}" (not in Twig/Nunjucks common subset)`,
          snippet: tagMatch[0],
        });
      }
      if (inner.includes("|")) {
        errors.push({
          file,
          line: lineNum,
          message: "Filter operator '|' is forbidden inside template tags for strict Twig/Nunjucks compatibility",
          snippet: tagMatch[0],
        });
      }
    }

    // 2. Validate {{ ... }} output expressions
    const exprRegex = /\{\{\s*([\s\S]*?)\s*\}\}/g;
    let exprMatch: RegExpExecArray | null;
    while ((exprMatch = exprRegex.exec(lineText)) !== null) {
      const expr = exprMatch[1].trim();
      if (expr.includes("|")) {
        errors.push({
          file,
          line: lineNum,
          message: "Filters ('|') are disallowed in output expressions",
          snippet: exprMatch[0],
        });
      }
      if (/[()]/.test(expr)) {
        errors.push({
          file,
          line: lineNum,
          message: "Function calls are disallowed in output expressions",
          snippet: exprMatch[0],
        });
      }
      if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(expr)) {
        errors.push({
          file,
          line: lineNum,
          message: `Only simple variable paths are allowed inside {{ ... }}: got "${expr}"`,
          snippet: exprMatch[0],
        });
      }
    }
  });

  return errors;
}
