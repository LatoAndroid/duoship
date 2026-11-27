/**
 * PDF Export Palette & WCAG 2.1 Contrast Calculator for NoteCraft Demo.
 */

function srgbToLinear(channel) {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function hexToRgb(hex) {
  const clean = String(hex || "").replace(/^#/, "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid 6-digit hex color: "${hex}"`);
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map(srgbToLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return Number(((bright + 0.05) / (dark + 0.05)).toFixed(2));
}

/**
 * Returns the colors used to render an exported white-paper PDF preview.
 *
 * NOTE (Intentional Demo Bug):
 * Under `editorTheme === "dark"`, headerInk and metaInk currently inherit
 * light-on-dark editor tokens (#cbd5e1 / #e2e8f0) onto white PDF paper (#ffffff),
 * causing unreadable pale gray PDF headers (< 2:1 contrast).
 */
export function getExportPalette(editorTheme = "light") {
  if (editorTheme === "dark") {
    return {
      paperBg: "#ffffff",
      headerBg: "#f8fafc",
      headerInk: "#cbd5e1",
      metaInk: "#e2e8f0",
      bodyInk: "#334155",
      divider: "#e2e8f0",
    };
  }
  return {
    paperBg: "#ffffff",
    headerBg: "#f8fafc",
    headerInk: "#0f172a",
    metaInk: "#475569",
    bodyInk: "#1e293b",
    divider: "#cbd5e1",
  };
}
