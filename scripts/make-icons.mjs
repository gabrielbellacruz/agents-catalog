#!/usr/bin/env node
// Generates the desktop app icons from one SVG design.
//   node scripts/make-icons.mjs
// Needs rsvg-convert (brew install librsvg) and, for the macOS .icns, iconutil (macOS).
// Outputs are committed, so builds and CI do not need these tools.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const buildDir = path.join(root, "client", "build");
const assetsDir = path.join(root, "client", "src", "assets");

/**
 * The icon: a navy tile with the lava "stacked layers" mark (catalog layers / connectors).
 * `inset` is the tile margin on the 1024 canvas: 100 follows Apple's icon grid; Windows uses less.
 */
function iconSvg({ inset, radius }) {
  const size = 1024 - inset * 2;
  // Mark drawn on a 32-unit grid (x 3..29, y 3..31), scaled to ~52% of the tile.
  const scale = (size * 0.6) / 28;
  const tx = 512 - 16 * scale;
  const ty = 512 - 17 * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2A4A55"/>
      <stop offset="0.55" stop-color="#1B3139"/>
      <stop offset="1" stop-color="#0B2026"/>
    </linearGradient>
    <linearGradient id="lava" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FF6A4F"/>
      <stop offset="1" stop-color="#FF3621"/>
    </linearGradient>
    <linearGradient id="lavaDeep" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FF3621"/>
      <stop offset="1" stop-color="#D41400"/>
    </linearGradient>
    <linearGradient id="shine" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.10"/>
      <stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0"/>
    </linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="${size * 0.012}" stdDeviation="${size * 0.018}" flood-color="#000000" flood-opacity="0.35"/>
    </filter>
  </defs>
  <rect x="${inset}" y="${inset}" width="${size}" height="${size}" rx="${radius}" fill="url(#tile)"/>
  <rect x="${inset}" y="${inset}" width="${size}" height="${size}" rx="${radius}" fill="url(#shine)"/>
  <rect x="${inset + 1.5}" y="${inset + 1.5}" width="${size - 3}" height="${size - 3}" rx="${radius - 1.5}" fill="none" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="3"/>
  <g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${scale.toFixed(4)})" filter="url(#shadow)">
    <path fill="url(#lavaDeep)" opacity="0.62" d="M3 21.6 16 28.8 29 21.6v2.2L16 31 3 23.8z"/>
    <path fill="url(#lavaDeep)" opacity="0.85" d="M3 15.4 16 22.6 29 15.4v3.6L16 26.2 3 19z"/>
    <path fill="url(#lava)" d="M16 3 29 10.2 16 17.4 3 10.2z"/>
  </g>
</svg>
`;
}

function render(svgFile, px, out) {
  execFileSync("rsvg-convert", ["-w", String(px), "-h", String(px), "-o", out, svgFile]);
}

/** Pack PNG images into a .ico (PNG-compressed entries, supported since Windows Vista). */
function writeIco(pngs, out) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  fs.writeFileSync(out, Buffer.concat([header, dir, ...pngs.map((p) => p.data)]));
}

fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(assetsDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agents-icons-"));

const macSvg = path.join(buildDir, "icon.svg");
const winSvg = path.join(tmp, "icon-win.svg");
fs.writeFileSync(macSvg, iconSvg({ inset: 100, radius: 185 }));
fs.writeFileSync(winSvg, iconSvg({ inset: 40, radius: 190 }));

// Master PNG (electron-builder fallback) and the window icon used at runtime.
render(macSvg, 1024, path.join(buildDir, "icon.png"));
render(winSvg, 512, path.join(assetsDir, "icon.png"));

// macOS .icns
if (process.platform === "darwin") {
  const iconset = path.join(tmp, "icon.iconset");
  fs.mkdirSync(iconset);
  for (const s of [16, 32, 128, 256, 512]) {
    render(macSvg, s, path.join(iconset, `icon_${s}x${s}.png`));
    render(macSvg, s * 2, path.join(iconset, `icon_${s}x${s}@2x.png`));
  }
  execFileSync("iconutil", ["-c", "icns", iconset, "-o", path.join(buildDir, "icon.icns")]);
} else {
  console.warn("Skipping icon.icns: iconutil is only available on macOS.");
}

// Windows .ico
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
writeIco(
  icoSizes.map((size) => {
    const out = path.join(tmp, `w${size}.png`);
    render(winSvg, size, out);
    return { size, data: fs.readFileSync(out) };
  }),
  path.join(buildDir, "icon.ico"),
);

// Web catalog favicon uses the same design.
fs.copyFileSync(macSvg, path.join(root, "app", "public", "favicon.svg"));

fs.rmSync(tmp, { recursive: true, force: true });
for (const f of ["icon.svg", "icon.png", "icon.icns", "icon.ico"]) {
  const p = path.join(buildDir, f);
  if (fs.existsSync(p)) console.log(`${path.relative(root, p)}  ${fs.statSync(p).size} bytes`);
}
console.log(`${path.relative(root, path.join(assetsDir, "icon.png"))}  (window icon)`);
