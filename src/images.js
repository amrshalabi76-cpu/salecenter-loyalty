'use strict';
// Generates wallet images (stamp strip, icons, logos) with sharp. Results are cached in memory.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const config = require('./config');

const CHAR = '#1E1F23';
const CHAR2 = '#2B2D32';
const ORANGE = '#F48C06';

const asset = f => path.join(config.root, 'assets', f);
const b64 = f => fs.readFileSync(asset(f)).toString('base64');
const LOGO_STACK_DARK = b64('logo-stack-dark.png');     // 1071x434
const LOGO_STACK_ORANGE = b64('logo-stack-orange.png');
const STACK_RATIO = 434 / 1071;

const cache = new Map();
async function cached(key, fn) {
  if (!cache.has(key)) {
    const p = fn();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
    if (cache.size > 400) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}

function giftSvg(cx, cy, s, color) {
  // simple gift box icon centred on cx,cy, size s
  const w = s, h = s * 0.62, x = cx - w / 2, y = cy - h / 2 + s * 0.12;
  const sw = Math.max(2, s * 0.06);
  return `<g fill="none" stroke="${color}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round">
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${s * 0.06}"/>
    <rect x="${x - s * 0.06}" y="${y - s * 0.2}" width="${w + s * 0.12}" height="${s * 0.2}" rx="${s * 0.05}"/>
    <line x1="${cx}" y1="${y - s * 0.2}" x2="${cx}" y2="${y + h}"/>
    <path d="M${cx} ${y - s * 0.2} C ${cx - s * 0.35} ${y - s * 0.55}, ${cx - s * 0.45} ${y - s * 0.15}, ${cx} ${y - s * 0.2} Z"/>
    <path d="M${cx} ${y - s * 0.2} C ${cx + s * 0.35} ${y - s * 0.55}, ${cx + s * 0.45} ${y - s * 0.15}, ${cx} ${y - s * 0.2} Z"/>
  </g>`;
}

// Stamp strip: `stamps` filled out of `required`; last slot shows a gift. ready=true -> all filled + glow.
function stripSvg({ stamps, required, ready, width, height, pad = 0.05 }) {
  const n = Math.max(2, Math.min(12, required));
  const rows = n > 6 ? 2 : 1;
  const perRow = Math.ceil(n / rows);
  const padX = width * pad, padY = height * (rows === 1 ? 0.16 : 0.08);
  const cellW = (width - padX * 2) / perRow;
  const cellH = (height - padY * 2) / rows;
  const r = Math.min(cellW * 0.42, cellH * 0.42);
  let out = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="${CHAR}"/>`;
  const filled = ready ? n : Math.max(0, Math.min(n, stamps));
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / perRow), col = i % perRow;
    // right-to-left order (Arabic): first stamp on the right
    const cx = width - padX - cellW * (col + 0.5);
    const cy = padY + cellH * (row + 0.5);
    const isGift = i === n - 1;
    if (i < filled) {
      out += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${ORANGE}"/>`;
      if (isGift) out += giftSvg(cx, cy, r * 1.0, CHAR);
      else {
        const lw = r * 1.42, lh = lw * STACK_RATIO;
        out += `<image x="${cx - lw / 2}" y="${cy - lh / 2}" width="${lw}" height="${lh}" transform="rotate(-12 ${cx} ${cy})" xlink:href="data:image/png;base64,${LOGO_STACK_DARK}"/>`;
      }
    } else {
      const sw = Math.max(2, r * 0.07);
      out += `<circle cx="${cx}" cy="${cy}" r="${r - sw / 2}" fill="${CHAR2}" stroke="${isGift ? ORANGE : '#4A4D55'}" stroke-width="${sw}" ${isGift ? '' : `stroke-dasharray="${r * 0.22} ${r * 0.16}"`}/>`;
      if (isGift) out += giftSvg(cx, cy, r * 1.0, ORANGE);
    }
  }
  return out + '</svg>';
}

function strip({ stamps, required, ready = false, width = 1125, height = 432, pad = 0.05 }) {
  const key = `strip:${stamps}:${required}:${ready ? 1 : 0}:${width}x${height}:${pad}`;
  return cached(key, () => sharp(Buffer.from(stripSvg({ stamps, required, ready, width, height, pad }))).png().toBuffer());
}

// Square icon: stacked orange logo on charcoal.
function icon(size) {
  return cached(`icon:${size}`, () => {
    const lw = size * 0.8, lh = lw * STACK_RATIO;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${size}" height="${size}">
      <rect width="100%" height="100%" fill="${CHAR}"/>
      <image x="${(size - lw) / 2}" y="${(size - lh) / 2}" width="${lw}" height="${lh}" xlink:href="data:image/png;base64,${LOGO_STACK_ORANGE}"/></svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
  });
}

// Pass logo: horizontal orange logo (transparent), fits width.
function passLogo(width) {
  return cached(`logo:${width}`, () => sharp(asset('logo-h-orange.png')).resize({ width }).png().toBuffer());
}

// Circle logo for Google Wallet (charcoal circle-friendly square)
function googleLogo() { return icon(660); }

module.exports = { strip, stripSvg, icon, passLogo, googleLogo, COLORS: { CHAR, CHAR2, ORANGE } };
