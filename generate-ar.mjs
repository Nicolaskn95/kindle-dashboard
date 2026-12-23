import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

// Gera, só no PC:
//   public/photo.png  -> foto + cartões fixos (fundo da tela)
//   public/ar/*.png   -> um recorte por valor possível; o dash.sh cola o que corresponde
//                        ao estado do ar lido do Home Assistant
// As posições de SLOTS precisam bater com as do kindle/dash.sh.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '.env') });

const WIDTH = 1072;
const HEIGHT = 1448;
const WALLPAPER_URL = (process.env.WALLPAPER_URL || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');
const ASSETS_DIR = path.join(__dirname, 'assets');
const SPRITES_DIR = path.join(PUBLIC_DIR, 'ar');

// ---------- Wallpaper pessoal (assets/wallpaper.* ou WALLPAPER_URL) ----------

async function loadWallpaperDataUri() {
  let rawBuffer = null;

  if (WALLPAPER_URL) {
    try {
      const res = await fetch(WALLPAPER_URL, {
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) {
        rawBuffer = Buffer.from(await res.arrayBuffer());
        console.log('[dashboard] Wallpaper carregado via WALLPAPER_URL.');
      } else {
        console.warn(`[dashboard] WALLPAPER_URL retornou HTTP ${res.status}.`);
      }
    } catch (err) {
      console.warn('[dashboard] Falha ao baixar WALLPAPER_URL:', err.message);
    }
  }

  if (!rawBuffer) {
    const candidates = [
      'wallpaper.jpg',
      'wallpaper.jpeg',
      'wallpaper.png',
      'wallpaper.webp',
    ];
    for (const file of candidates) {
      const fullPath = path.join(ASSETS_DIR, file);
      try {
        rawBuffer = await fs.readFile(fullPath);
        console.log(`[dashboard] Wallpaper carregado de assets/${file}.`);
        break;
      } catch {
        // tenta próximo formato
      }
    }
  }

  if (!rawBuffer) return null;

  // Otimiza a foto para tela E-Ink 1072x1448 (enquadramento automático + contraste)
  const processed = await sharp(rawBuffer)
    .rotate()
    .resize(WIDTH, HEIGHT, { fit: 'cover', position: 'attention' })
    .grayscale()
    .normalise()
    .jpeg({ quality: 92 })
    .toBuffer();

  return `data:image/jpeg;base64,${processed.toString('base64')}`;
}

// ---------- Layout ----------

const DARK = '#111111';
const LIGHT = '#FFFFFF';

// x, y, largura e altura das áreas que mudam
const SLOTS = {
  st: { x: 56, y: 134, w: 560, h: 60, bg: DARK },
  amb: { x: 796, y: 98, w: 220, h: 104, bg: DARK },
  tgt: { x: 204, y: 1018, w: 226, h: 104, bg: LIGHT },
  t23: { x: 606, y: 1018, w: 201, h: 104, bg: LIGHT },
  t24: { x: 825, y: 1018, w: 201, h: 104, bg: LIGHT },
  on: { x: 46, y: 1136, w: 314, h: 96, bg: LIGHT },
  off: { x: 379, y: 1136, w: 314, h: 96, bg: LIGHT },
  wf: { x: 712, y: 1136, w: 314, h: 96, bg: LIGHT },
  hum: { x: 46, y: 1280, w: 314, h: 56, bg: LIGHT },
  pow: { x: 379, y: 1280, w: 314, h: 56, bg: LIGHT },
  fil: { x: 712, y: 1246, w: 314, h: 92, bg: LIGHT },
  // Aviso no lugar do botão Sair, em qualquer aba
  exit: { x: 420, y: 1372, w: 140, h: 60, bg: DARK },
};

const CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #FFFFFF; color: ${DARK}; overflow: hidden;
    font-family: "Inter", "DejaVu Sans", "Liberation Sans", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .box { position: absolute; display: flex; align-items: center; justify-content: center; }
  .card { border-radius: 24px; }
  .label { font-size: 16px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; }
  .btn { width: 100%; height: 100%; border: 3px solid ${DARK}; border-radius: 20px; background: ${LIGHT};
    display: flex; align-items: center; justify-content: center; font-size: 30px; font-weight: 700; }
  .btn.active { background: ${DARK}; color: ${LIGHT}; }
  .sign { font-size: 56px; font-weight: 600; line-height: 1; }
  .st { width: 100%; font-size: 40px; font-weight: 700; color: ${LIGHT}; letter-spacing: -0.02em; white-space: nowrap; }
  .amb { width: 100%; text-align: right; font-size: 90px; font-weight: 800; color: ${LIGHT}; letter-spacing: -0.04em; line-height: 1; }
  .tgt { text-align: center; line-height: 1; }
  .tgt b { display: block; margin-top: 4px; font-size: 68px; font-weight: 800; letter-spacing: -0.03em; }
  .info { font-size: 36px; font-weight: 700; }
  .filter { text-align: center; font-size: 34px; font-weight: 700; line-height: 1.15; }
  .filter .label { display: block; }
  .tabs { left: 28px; top: 18px; width: 1016px; height: 60px; padding: 5px; border-radius: 18px; background: ${LIGHT}; gap: 6px; }
  .tabs div { flex: 1; height: 50px; line-height: 50px; text-align: center; border-radius: 14px; font-size: 19px; font-weight: 700; letter-spacing: 0.04em; color: #444444; }
  .tabs .active { background: ${DARK}; color: ${LIGHT}; }
  .foot { border-radius: 20px; background: ${LIGHT}; gap: 12px; }
  .foot .sign { font-size: 32px; }
`;

const box = ({ x, y, w, h, bg }, content = '', cls = '') =>
  `<div class="box ${cls}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;${bg ? `background:${bg};` : ''}">${content}</div>`;

const button = (content, active = false) => `<div class="btn ${active ? 'active' : ''}">${content}</div>`;

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** { slot: { sufixo do arquivo: html } } — gera public/ar/<slot>_<sufixo>.png */
function buildSprites() {
  const numbers = (values, render) =>
    Object.fromEntries([...values.map((v) => [v, render(v)]), ['na', render(null)]]);
  const toggle = (label) => ({ 0: button(label), 1: button(label, true) });
  const status = (text) => `<div class="st">${text}</div>`;
  const info = (text) => `<div class="info">${text}</div>`;
  const filter = (label, text) => `<div class="filter"><span class="label">${label}</span>${text}</div>`;

  return {
    st: {
      cool: status('Ligado · Resfriar'),
      dry: status('Ligado · Desumidificar'),
      fan_only: status('Ligado · Ventilar'),
      auto: status('Ligado · Automático'),
      on: status('Ligado'),
      off: status('Desligado'),
      unavailable: status('Ar fora da rede'),
      offline: status('Sem conexão com o PC'),
      sending: status('Enviando…'),
      error: status('O comando falhou'),
    },
    amb: numbers(range(5, 45), (v) => `<div class="amb">${v ?? '--'}°</div>`),
    tgt: numbers(
      range(16, 30),
      (v) => `<div class="tgt"><span class="label">Alvo</span><b>${v ?? '--'}°</b></div>`
    ),
    hum: numbers(range(0, 100), (v) => info(v === null ? '--' : `${v}%`)),
    // Potência em dezenas de watts: pow_23 = 230 W
    pow: numbers(range(0, 250), (v) => info(v === null ? '--' : `${v * 10} W`)),
    fil: {
      normal: filter('Filtro', 'Limpo'),
      wash: button(filter('Filtro sujo', 'Já lavei')),
      replace: button(filter('Trocar filtro', 'Já troquei')),
      confirm: button(filter('Zerar o alerta?', 'Confirmar'), true),
      na: filter('Filtro', '--'),
    },
    exit: { wait: `<span class="label" style="color:${LIGHT}">Saindo…</span>` },
    on: toggle('Ligar'),
    off: toggle('Desligar'),
    wf: toggle('WindFree'),
    t23: toggle('23°'),
    t24: toggle('24°'),
  };
}

function buildBackgroundHtml(wallpaperDataUri) {
  const infoLabel = (slot, text) => box({ ...SLOTS[slot], y: 1252, h: 26, bg: '' }, `<span class="label">${text}</span>`);
  const luz = '<span class="label">Luz</span>';
  return `
    ${wallpaperDataUri ? `<img src="${wallpaperDataUri}" style="position:absolute;left:0;top:0;width:${WIDTH}px;height:${HEIGHT}px" alt="">` : ''}
    <div class="box tabs"><div>Agenda</div><div>Clima Tempo</div><div class="active">Ar-condicionado</div></div>
    ${box({ x: 28, y: 92, w: 1016, h: 116, bg: DARK }, '', 'card')}
    <div class="label" style="position:absolute;left:56px;top:110px;color:#CFCFCF">Ar do quarto</div>
    <div class="label" style="position:absolute;right:${WIDTH - 780}px;top:128px;color:#CFCFCF;text-align:right;line-height:1.4">Temperatura<br>do quarto</div>

    ${box({ x: 28, y: 1000, w: 1016, h: 354, bg: LIGHT }, '', 'card')}
    ${box({ x: 46, y: 1018, w: 150, h: 104 }, button('<span class="sign">−</span>'))}
    ${box({ x: 438, y: 1018, w: 150, h: 104 }, button('<span class="sign">+</span>'))}
    ${infoLabel('hum', 'Umidade')}
    ${infoLabel('pow', 'Consumo')}

    ${box({ x: 28, y: 1372, w: 210, h: 60 }, `<span class="sign">−</span>${luz}`, 'foot')}
    ${box(
      { x: 254, y: 1372, w: 150, h: 60 },
      `<svg width="22" height="22" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5" fill="none" stroke="${DARK}" stroke-width="2.4"/><path d="M12 2.5 A9.5 9.5 0 0 0 12 21.5 Z" fill="${DARK}"/></svg><span class="label">Cor</span>`,
      'foot'
    )}
    ${box({ x: 420, y: 1372, w: 140, h: 60 }, '<span class="label">Sair</span>', 'foot')}
    ${box({ x: 576, y: 1372, w: 242, h: 60 }, '<span class="label">Liga / apaga luz</span>', 'foot')}
    ${box({ x: 834, y: 1372, w: 210, h: 60 }, `${luz}<span class="sign">+</span>`, 'foot')}
  `;
}

// ---------- Renderização ----------

async function screenshot(page, bodyHtml, width, height) {
  await page.setViewportSize({ width, height });
  const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@600;700;800&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body>${bodyHtml}</body></html>`;
  await page.setContent(html, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  return page.screenshot({ type: 'png' });
}

/** PNG de 8 bits em tons de cinza sem alpha, o formato que o Kindle espera */
const saveGray = (image, outPath) =>
  image.removeAlpha().toColourspace('b-w').png({ compressionLevel: 9, palette: false }).toFile(outPath);

async function renderSprites(page) {
  await fs.rm(SPRITES_DIR, { recursive: true, force: true });
  await fs.mkdir(SPRITES_DIR, { recursive: true });
  let count = 0;
  for (const [name, variants] of Object.entries(buildSprites())) {
    const { w, h, bg } = SLOTS[name];
    const entries = Object.entries(variants);
    const columns = Math.floor(2000 / w);
    const at = (i) => ({ x: (i % columns) * w, y: Math.floor(i / columns) * h });
    const sheet = await screenshot(
      page,
      entries.map(([, html], i) => box({ ...at(i), w, h, bg }, html)).join(''),
      columns * w,
      Math.ceil(entries.length / columns) * h
    );
    for (const [i, [suffix]] of entries.entries()) {
      const { x, y } = at(i);
      await saveGray(
        sharp(sheet).extract({ left: x, top: y, width: w, height: h }),
        path.join(SPRITES_DIR, `${name}_${suffix}.png`)
      );
      count++;
    }
  }
  console.log(`[dashboard] Salvos ${count} recortes em public/ar/.`);
}

async function main() {
  const wallpaperDataUri = await loadWallpaperDataUri();
  if (!wallpaperDataUri) {
    console.warn('[dashboard] Sem foto em assets/wallpaper.*: usando fundo branco.');
  }
  await fs.mkdir(PUBLIC_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    const background = await screenshot(page, buildBackgroundHtml(wallpaperDataUri), WIDTH, HEIGHT);
    await saveGray(sharp(background), path.join(PUBLIC_DIR, 'photo.png'));
    console.log('[dashboard] Salvo public/photo.png.');
    await renderSprites(page);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[dashboard] Erro fatal:', err);
  process.exit(1);
});
