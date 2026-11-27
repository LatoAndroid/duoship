import assert from "node:assert/strict";
import { test } from "node:test";
import { contrastRatio, getExportPalette } from "../src/export-theme.mjs";

test("light mode PDF export keeps high-contrast dark ink on white paper", () => {
  const p = getExportPalette("light");
  assert.equal(p.paperBg, "#ffffff");
  assert.ok(contrastRatio(p.headerInk, p.headerBg) >= 7.0, "Light header contrast must be >= 7.0 (WCAG AAA)");
  assert.ok(contrastRatio(p.metaInk, p.headerBg) >= 4.5, "Light meta contrast must be >= 4.5 (WCAG AA)");
});

test("dark mode PDF export must still render crisp dark ink on white paper", () => {
  const p = getExportPalette("dark");
  assert.equal(p.paperBg, "#ffffff");
  const headerContrast = contrastRatio(p.headerInk, p.headerBg);
  const metaContrast = contrastRatio(p.metaInk, p.headerBg);
  assert.ok(
    headerContrast >= 7.0,
    `Dark mode exported PDF header contrast too low: ${headerContrast}:1 (expected >= 7.0:1)`
  );
  assert.ok(
    metaContrast >= 4.5,
    `Dark mode exported PDF meta contrast too low: ${metaContrast}:1 (expected >= 4.5:1)`
  );
});
