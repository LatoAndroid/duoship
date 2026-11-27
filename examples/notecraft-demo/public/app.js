let currentTheme = "dark";

async function refreshPreview() {
  const resp = await fetch(`/api/export-palette?theme=${encodeURIComponent(currentTheme)}`);
  const data = await resp.json();
  const { palette, headerContrast, metaContrast, pass } = data;

  document.body.className = currentTheme === "dark" ? "theme-dark" : "theme-light";
  document.getElementById("btn-theme").textContent =
    currentTheme === "dark" ? "Editor: Dark Mode" : "Editor: Light Mode";

  const paper = document.getElementById("pdf-paper");
  const header = document.getElementById("pdf-header");
  const titleEl = document.getElementById("pdf-title");
  const metaEl = document.getElementById("pdf-meta");
  const bodyEl = document.getElementById("pdf-body");
  const badge = document.getElementById("contrast-badge");
  const audit = document.getElementById("audit-note");

  paper.style.background = palette.paperBg;
  paper.className = `pdf-paper ${pass ? "pass-border" : "fail-border"}`;
  header.style.background = palette.headerBg;
  header.style.borderBottomColor = palette.divider;
  titleEl.style.color = palette.headerInk;
  metaEl.style.color = palette.metaInk;
  bodyEl.style.color = palette.bodyInk;

  titleEl.textContent = document.getElementById("note-title").value;
  bodyEl.textContent = document.getElementById("note-body").value;

  badge.className = `status-pill ${pass ? "pass" : "fail"}`;
  badge.textContent = pass
    ? `PASS · Header ${headerContrast}:1 (AAA)`
    : `FAIL · Header ${headerContrast}:1 (< 7.0:1)`;

  audit.textContent = pass
    ? `Verified: white-paper PDF export kept crisp dark ink (${palette.headerInk}) while the editor stayed in ${currentTheme} mode.`
    : `Regression: PDF header inherited pale dark-mode token ${palette.headerInk} on ${palette.headerBg} (contrast ${headerContrast}:1, meta ${metaContrast}:1).`;
}

document.getElementById("btn-theme").addEventListener("click", () => {
  currentTheme = currentTheme === "dark" ? "light" : "dark";
  refreshPreview();
});
document.getElementById("note-title").addEventListener("input", refreshPreview);
document.getElementById("note-body").addEventListener("input", refreshPreview);

refreshPreview();
