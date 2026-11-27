import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { contrastRatio, getExportPalette } from "./src/export-theme.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 4700);
const HOST = process.env.HOST || "127.0.0.1";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (url.pathname === "/api/export-palette") {
    const theme = url.searchParams.get("theme") === "light" ? "light" : "dark";
    const palette = getExportPalette(theme);
    const headerContrast = contrastRatio(palette.headerInk, palette.headerBg);
    const metaContrast = contrastRatio(palette.metaInk, palette.headerBg);
    const body = JSON.stringify({
      theme,
      palette,
      headerContrast,
      metaContrast,
      pass: headerContrast >= 7.0 && metaContrast >= 4.5,
    });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(body);
    return;
  }

  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
  const full = path.resolve(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(full)) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }
  const ext = path.extname(full);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  res.end(fs.readFileSync(full));
});

server.listen(PORT, HOST, () => {
  console.log(`[notecraft-demo] Running at http://${HOST}:${PORT}`);
});
