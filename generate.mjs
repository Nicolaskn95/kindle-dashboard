import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ical from 'node-ical';
import { chromium } from 'playwright';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '.env') });

const WIDTH = 1072;
const HEIGHT = 1448;
const LAT = Number(process.env.LAT ?? -23.5015);
const LON = Number(process.env.LON ?? -47.4526);
const LOCATION_NAME = process.env.LOCATION_NAME || 'Sorocaba, SP';
const TIMEZONE = process.env.TZ || 'America/Sao_Paulo';
const GCAL_ICS_URL = (process.env.GCAL_ICS_URL || '').trim();
const FORECAST_DAYS = 4;
const AGENDA_DAYS = 7;
const MAX_EVENTS = 6;
const OUTPUT_PATH = path.join(__dirname, 'public', 'dashboard.png');

// ---------- Utilitários de data com timezone explícito ----------

function getDateParts(date, timeZone = TIMEZONE) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((p) => [p.type, p.value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    timeStr: `${parts.hour}:${parts.minute}`,
  };
}

function addDaysToDateKey(dateKey, days) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  const yy = String(utc.getUTCFullYear()).padStart(4, '0');
  const mm = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(utc.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function capitalize(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function formatDateKeyLabel(dateKey, todayKey, tomorrowKey) {
  if (dateKey === todayKey) return 'HOJE';
  if (dateKey === tomorrowKey) return 'AMANHÃ';
  const [y, m, d] = dateKey.split('-').map(Number);
  const utcMidday = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const weekday = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'UTC',
    weekday: 'short',
  })
    .format(utcMidday)
    .replace('.', '')
    .toUpperCase();
  const month = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'UTC',
    month: 'short',
  })
    .format(utcMidday)
    .replace('.', '')
    .toUpperCase();
  return `${weekday}, ${String(d).padStart(2, '0')} ${month}`;
}

function formatShortDay(dateKey, todayKey, tomorrowKey) {
  if (dateKey === tomorrowKey) return 'Amanhã';
  if (dateKey === todayKey) return 'Hoje';
  const [y, m, d] = dateKey.split('-').map(Number);
  const utcMidday = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const weekday = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'UTC',
    weekday: 'short',
  })
    .format(utcMidday)
    .replace('.', '');
  return `${capitalize(weekday)} ${String(d).padStart(2, '0')}`;
}

function formatHeaderDate(now) {
  const formatted = new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIMEZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(now);
  return capitalize(formatted);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// ---------- Clima (Open-Meteo + gráfico 12h) ----------

function describeWeatherCode(code) {
  const map = {
    0: { label: 'Céu limpo', icon: 'clear' },
    1: { label: 'Predom. limpo', icon: 'partly' },
    2: { label: 'Parcialmente nublado', icon: 'partly' },
    3: { label: 'Nublado', icon: 'cloudy' },
    45: { label: 'Neblina', icon: 'fog' },
    48: { label: 'Nevoeiro', icon: 'fog' },
    51: { label: 'Garoa leve', icon: 'drizzle' },
    53: { label: 'Garoa moderada', icon: 'drizzle' },
    55: { label: 'Garoa forte', icon: 'drizzle' },
    56: { label: 'Garoa congelante', icon: 'drizzle' },
    57: { label: 'Garoa intensa', icon: 'drizzle' },
    61: { label: 'Chuva fraca', icon: 'rain' },
    63: { label: 'Chuva moderada', icon: 'rain' },
    65: { label: 'Chuva forte', icon: 'rain' },
    66: { label: 'Chuva gelada', icon: 'rain' },
    67: { label: 'Chuva forte', icon: 'rain' },
    71: { label: 'Neve fraca', icon: 'snow' },
    73: { label: 'Neve moderada', icon: 'snow' },
    75: { label: 'Neve forte', icon: 'snow' },
    77: { label: 'Granizo fino', icon: 'snow' },
    80: { label: 'Pancadas leves', icon: 'rain' },
    81: { label: 'Pancadas de chuva', icon: 'rain' },
    82: { label: 'Tempestade', icon: 'storm' },
    85: { label: 'Neve esparsa', icon: 'snow' },
    86: { label: 'Neve intensa', icon: 'snow' },
    95: { label: 'Trovoadas', icon: 'storm' },
    96: { label: 'Tempestade c/ granizo', icon: 'storm' },
    99: { label: 'Tempestade forte', icon: 'storm' },
  };
  return map[code] || { label: 'Tempo variável', icon: 'cloudy' };
}

function getWeatherSvg(iconType, { isDay = 1, size = 96, color = '#111111', bg = 'none' } = {}) {
  const sw = size >= 70 ? 2.6 : 3.2;
  const stroke = `stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" fill="none"`;

  switch (iconType) {
    case 'clear':
      if (!isDay) {
        return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
          <path ${stroke} d="M43 37.5A16 16 0 0 1 26.5 14a16.5 16.5 0 1 0 23.5 23.5 16 16 0 0 1-7 0Z"/>
        </svg>`;
      }
      return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="11" ${stroke}/>
        <path ${stroke} d="M32 9v5M32 50v5M9 32h5M50 32h5M15.8 15.8l3.6 3.6M44.6 44.6l3.6 3.6M48.2 15.8l-3.6 3.6M19.4 44.6l-3.6 3.6"/>
      </svg>`;

    case 'partly':
      return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="24" cy="24" r="8" ${stroke}/>
        <path ${stroke} d="M24 10v3M10 24h3M14.2 14.2l2.1 2.1M33.8 14.2l-2.1 2.1"/>
        <path stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" fill="${bg}" d="M22 47h26a8.8 8.8 0 0 0 1.4-17.5A12.5 12.5 0 0 0 25 27a10 10 0 0 0-3 20Z"/>
      </svg>`;

    case 'fog':
      return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <path ${stroke} d="M18 32h28a8 8 0 0 0 1-15.9A12 12 0 0 0 24 14a9.5 9.5 0 0 0-6 18Z"/>
        <path ${stroke} d="M13 40h38M17 48h30M23 55h18"/>
      </svg>`;

    case 'drizzle':
      return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <path ${stroke} d="M18 37h28a8.8 8.8 0 0 0 1.3-17.5A12.5 12.5 0 0 0 23 17a10 10 0 0 0-5 20Z"/>
        <path ${stroke} d="M23 45l-2 6M32 45l-2 6M41 45l-2 6"/>
      </svg>`;

    case 'rain':
      return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <path ${stroke} d="M18 36h28a8.8 8.8 0 0 0 1.3-17.5A12.5 12.5 0 0 0 23 16a10 10 0 0 0-5 20Z"/>
        <path ${stroke} d="M21 43l-3.5 11M32 43l-3.5 11M43 43l-3.5 11"/>
      </svg>`;

    case 'storm':
      return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <path ${stroke} d="M18 35h28a8.8 8.8 0 0 0 1.3-17.5A12.5 12.5 0 0 0 23 15a10 10 0 0 0-5 20Z"/>
        <path ${stroke} d="M34 35l-8 11h7l-3 10 10-13h-7l1-8Z"/>
      </svg>`;

    case 'snow':
      return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <path ${stroke} d="M18 36h28a8.8 8.8 0 0 0 1.3-17.5A12.5 12.5 0 0 0 23 16a10 10 0 0 0-5 20Z"/>
        <circle cx="22" cy="47" r="2.2" fill="${color}"/>
        <circle cx="32" cy="51" r="2.2" fill="${color}"/>
        <circle cx="42" cy="47" r="2.2" fill="${color}"/>
      </svg>`;

    case 'cloudy':
    default:
      return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <path ${stroke} d="M17 44h30a9.5 9.5 0 0 0 1.5-18.9A14 14 0 0 0 22 21.5 11.5 11.5 0 0 0 17 44Z"/>
      </svg>`;
  }
}

function getDropletSvg(size = 13, color = '#555555') {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:inline-block;vertical-align:-2px;"><path d="M12 2.7 6.3 10.6a7 7 0 1 0 11.4 0L12 2.7Z"/></svg>`;
}

function buildHourlyChartSvg(hourly) {
  if (!hourly || hourly.length === 0) {
    return `<div class="chart-empty">Dados horários indisponíveis</div>`;
  }

  const W = 948;
  const H = 228;
  const padL = 36;
  const padR = 36;
  const padTop = 38;
  const chartBottom = 166;
  const chartH = chartBottom - padTop;
  const count = hourly.length;
  const stepX = count > 1 ? (W - padL - padR) / (count - 1) : 0;

  const temps = hourly.map((h) => h.temp);
  const rawMin = Math.min(...temps);
  const rawMax = Math.max(...temps);
  const span = Math.max(4, rawMax - rawMin);
  const minT = rawMin - Math.max(1, Math.round(span * 0.25));
  const maxT = rawMax + Math.max(1, Math.round(span * 0.2));

  const tempY = (t) => {
    const ratio = (t - minT) / (maxT - minT || 1);
    return chartBottom - 16 - ratio * (chartH - 28);
  };

  const pts = hourly.map((h, i) => ({
    x: padL + i * stepX,
    y: tempY(h.temp),
    temp: h.temp,
    rainProb: h.rainProb,
    hourLabel: h.hourLabel,
  }));

  // Curva suave estilo Catmull-Rom -> Bézier cúbica com amortecimento
  let linePath = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    linePath += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }

  // Área sutil abaixo da curva de temperatura
  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${chartBottom} L ${pts[0].x.toFixed(1)} ${chartBottom} Z`;

  // Linhas de grade sutis
  const gridYs = [padTop + 10, padTop + chartH * 0.5, chartBottom];
  const gridSvg = gridYs
    .map(
      (y, idx) =>
        `<line x1="${padL - 12}" y1="${y.toFixed(1)}" x2="${W - padR + 12}" y2="${y.toFixed(1)}" stroke="${idx === 2 ? '#C8C8C8' : '#DDDDDD'}" stroke-width="${idx === 2 ? 1.5 : 1}" ${idx < 2 ? 'stroke-dasharray="4 6"' : ''}/>`
    )
    .join('');

  // Barras de probabilidade de chuva (cinza claro arredondado)
  const barW = 34;
  const maxBarH = chartH * 0.72;
  const barsSvg = pts
    .map((p) => {
      const h = Math.max(0, (p.rainProb / 100) * maxBarH);
      if (h < 2) return '';
      const bx = p.x - barW / 2;
      const by = chartBottom - h;
      return `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW}" height="${h.toFixed(1)}" rx="7" fill="#C8C8C8"/>`;
    })
    .join('');

  // Pontos, rótulos de temperatura e eixo X (hora + chuva%)
  const nodesSvg = pts
    .map((p) => {
      const labelY = Math.max(24, p.y - 16);
      return `
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="6" fill="#111111" stroke="#EFEFEF" stroke-width="2.8"/>
        <text x="${p.x.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" font-family="'JetBrains Mono', monospace" font-size="20" font-weight="700" fill="#111111">${p.temp}°</text>
        <text x="${p.x.toFixed(1)}" y="194" text-anchor="middle" font-family="'JetBrains Mono', monospace" font-size="18" font-weight="700" fill="#222222">${escapeHtml(p.hourLabel)}</text>
        <text x="${p.x.toFixed(1)}" y="218" text-anchor="middle" font-family="'JetBrains Mono', monospace" font-size="16" font-weight="500" fill="#555555">${p.rainProb}%</text>
      `;
    })
    .join('');

  return `
    <svg width="100%" height="${H}" viewBox="0 0 ${W} ${H}" aria-label="Previsão das próximas 12 horas">
      <defs>
        <linearGradient id="tempFade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#111111" stop-opacity="0.09"/>
          <stop offset="100%" stop-color="#111111" stop-opacity="0.0"/>
        </linearGradient>
      </defs>
      ${gridSvg}
      ${barsSvg}
      <path d="${areaPath}" fill="url(#tempFade)"/>
      <path d="${linePath}" fill="none" stroke="#111111" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round"/>
      ${nodesSvg}
    </svg>
  `;
}

async function fetchWeather(now) {
  const params = new URLSearchParams({
    latitude: String(LAT),
    longitude: String(LON),
    current:
      'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,is_day',
    hourly: 'temperature_2m,precipitation_probability',
    daily:
      'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: TIMEZONE,
    forecast_days: String(FORECAST_DAYS),
  });

  const url = `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) {
    throw new Error(`Open-Meteo retornou HTTP ${res.status}`);
  }
  const data = await res.json();

  const currentCode = data.current?.weather_code ?? 3;
  const currentInfo = describeWeatherCode(currentCode);

  const forecast = (data.daily?.time || []).slice(1, 4).map((dateKey, idx) => {
    const i = idx + 1;
    const code = data.daily.weather_code?.[i] ?? 3;
    const info = describeWeatherCode(code);
    return {
      dateKey,
      max: Math.round(data.daily.temperature_2m_max?.[i] ?? 0),
      min: Math.round(data.daily.temperature_2m_min?.[i] ?? 0),
      rainProb: Math.round(data.daily.precipitation_probability_max?.[i] ?? 0),
      icon: info.icon,
    };
  });

  // Fatia exatamente as próximas 12 horas a partir da hora atual no fuso configurado
  const nowParts = getDateParts(now);
  const currentHourPrefix = `${nowParts.dateKey}T${String(nowParts.hour).padStart(2, '0')}:00`;
  const hourlyTimes = data.hourly?.time || [];
  let startIdx = hourlyTimes.indexOf(currentHourPrefix);
  if (startIdx < 0) startIdx = 0;

  const hourly = [];
  for (let i = startIdx; i < Math.min(hourlyTimes.length, startIdx + 12); i++) {
    const iso = hourlyTimes[i];
    hourly.push({
      hourLabel: `${iso.slice(11, 13)}h`,
      temp: Math.round(data.hourly?.temperature_2m?.[i] ?? 0),
      rainProb: Math.round(data.hourly?.precipitation_probability?.[i] ?? 0),
    });
  }

  return {
    temp: Math.round(data.current?.temperature_2m ?? 0),
    feelsLike: Math.round(data.current?.apparent_temperature ?? 0),
    humidity: Math.round(data.current?.relative_humidity_2m ?? 0),
    isDay: data.current?.is_day ?? 1,
    description: currentInfo.label,
    icon: currentInfo.icon,
    max: Math.round(data.daily?.temperature_2m_max?.[0] ?? 0),
    min: Math.round(data.daily?.temperature_2m_min?.[0] ?? 0),
    rainProb: Math.round(data.daily?.precipitation_probability_max?.[0] ?? 0),
    forecast,
    hourly,
  };
}

// ---------- Google Agenda (.ics com suporte a RRULE) ----------

function extractText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'object' && typeof value.val === 'string') {
    return value.val.trim();
  }
  return String(value).trim();
}

function getAllDayDateKey(date) {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function expandEventInstances(ev, rangeStart, rangeEnd) {
  if (!ev || ev.type !== 'VEVENT' || !ev.start) return [];
  if (String(ev.status || '').toUpperCase() === 'CANCELLED') return [];

  if (typeof ical.expandRecurringEvent === 'function') {
    const expanded = ical.expandRecurringEvent(ev, {
      from: rangeStart,
      to: rangeEnd,
      includeOverrides: true,
      excludeExdates: true,
      expandOngoing: true,
    });

    return expanded
      .filter(
        (inst) =>
          String(inst.event?.status || '').toUpperCase() !== 'CANCELLED'
      )
      .map((inst) => ({
        summary: extractText(inst.summary || inst.event?.summary) || '(Sem título)',
        location: extractText(inst.event?.location),
        start: inst.start,
        end: inst.end || inst.start,
        allDay: Boolean(inst.isFullDay || inst.event?.datetype === 'date'),
      }));
  }

  return [];
}

async function fetchCalendarEvents(now) {
  if (!GCAL_ICS_URL) {
    return {
      configured: false,
      events: [],
      error: null,
    };
  }

  const res = await fetch(GCAL_ICS_URL, {
    signal: AbortSignal.timeout(20000),
    headers: { 'User-Agent': 'Kindle-EInk-Dashboard/2.0' },
  });
  if (!res.ok) {
    throw new Error(`Google Calendar ICS retornou HTTP ${res.status}`);
  }
  const icsText = await res.text();
  const parsed = ical.sync.parseICS(icsText);

  const nowParts = getDateParts(now);
  const todayKey = nowParts.dateKey;
  const endWindowKey = addDaysToDateKey(todayKey, AGENDA_DAYS - 1);

  const rangeStart = new Date(now.getTime() - 36 * 3600 * 1000);
  const rangeEnd = new Date(now.getTime() + (AGENDA_DAYS + 2) * 24 * 3600 * 1000);

  const normalized = [];

  for (const item of Object.values(parsed)) {
    if (!item || item.type !== 'VEVENT') continue;
    if (item.recurrenceid) continue;

    const instances = expandEventInstances(item, rangeStart, rangeEnd);

    for (const inst of instances) {
      if (inst.allDay) {
        const startKey = getAllDayDateKey(inst.start);
        const rawEndKey = inst.end ? getAllDayDateKey(inst.end) : startKey;
        const lastInclusiveKey =
          rawEndKey > startKey ? addDaysToDateKey(rawEndKey, -1) : startKey;

        let curKey = startKey < todayKey ? todayKey : startKey;
        const limitKey =
          lastInclusiveKey > endWindowKey ? endWindowKey : lastInclusiveKey;

        while (curKey <= limitKey) {
          normalized.push({
            dateKey: curKey,
            allDay: true,
            startTime: '00:00',
            endTime: '23:59',
            sortKey: `${curKey}T00:00`,
            isPast: false,
            isNow: curKey === todayKey,
            summary: String(inst.summary).trim(),
            location: String(inst.location || '').trim(),
          });
          curKey = addDaysToDateKey(curKey, 1);
        }
      } else {
        const sParts = getDateParts(inst.start);
        const eParts = getDateParts(inst.end || inst.start);
        const dateKey = sParts.dateKey;

        if (dateKey < todayKey || dateKey > endWindowKey) continue;

        const isPast =
          dateKey === todayKey &&
          inst.end instanceof Date &&
          inst.end.getTime() < now.getTime();
        const isNow =
          inst.start instanceof Date &&
          inst.end instanceof Date &&
          inst.start.getTime() <= now.getTime() &&
          inst.end.getTime() >= now.getTime();

        normalized.push({
          dateKey,
          allDay: false,
          startTime: sParts.timeStr,
          endTime: eParts.timeStr,
          sortKey: `${dateKey}T${sParts.timeStr}`,
          isPast,
          isNow,
          summary: String(inst.summary).trim(),
          location: String(inst.location || '').trim(),
        });
      }
    }
  }

  normalized.sort((a, b) => {
    if (a.dateKey !== b.dateKey) return a.dateKey.localeCompare(b.dateKey);
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    if (a.startTime !== b.startTime) return a.startTime.localeCompare(b.startTime);
    return a.summary.localeCompare(b.summary, 'pt-BR');
  });

  const deduped = [];
  const seen = new Set();
  for (const ev of normalized) {
    const sig = `${ev.dateKey}|${ev.allDay}|${ev.startTime}|${ev.endTime}|${ev.summary}`;
    if (!seen.has(sig)) {
      seen.add(sig);
      deduped.push(ev);
    }
  }

  return {
    configured: true,
    events: deduped,
    error: null,
  };
}

// ---------- Renderização HTML Bento Grid (TRMNL / Apple E-Ink) ----------

function buildHtml({ now, weather, calendar }) {
  const nowParts = getDateParts(now);
  const todayKey = nowParts.dateKey;
  const tomorrowKey = addDaysToDateKey(todayKey, 1);

  const visibleEvents = calendar.events.slice(0, MAX_EVENTS);
  const hiddenCount = Math.max(0, calendar.events.length - visibleEvents.length);

  const groups = [];
  const groupMap = new Map();
  for (const ev of visibleEvents) {
    if (!groupMap.has(ev.dateKey)) {
      const g = {
        dateKey: ev.dateKey,
        label: formatDateKeyLabel(ev.dateKey, todayKey, tomorrowKey),
        isToday: ev.dateKey === todayKey,
        items: [],
      };
      groupMap.set(ev.dateKey, g);
      groups.push(g);
    }
    groupMap.get(ev.dateKey).items.push(ev);
  }

  const forecastHtml = weather.forecast
    .map((day) => {
      const label = formatShortDay(day.dateKey, todayKey, tomorrowKey);
      return `
        <div class="bento-card forecast-card">
          <div class="fc-top">
            <span class="fc-day">${escapeHtml(label)}</span>
            <span class="fc-rain">${getDropletSvg(17, '#444444')} ${day.rainProb}%</span>
          </div>
          <div class="fc-bottom">
            ${getWeatherSvg(day.icon, { isDay: 1, size: 58, color: '#111111', bg: '#EFEFEF' })}
            <div class="fc-temps">
              <span class="fc-max">${day.max}°</span>
              <span class="fc-min">${day.min}°</span>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  let agendaBodyHtml = '';
  if (!calendar.configured) {
    agendaBodyHtml = `
      <div class="empty-state">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#444444" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="18" rx="4"/>
          <path d="M16 2v4M8 2v4M3 10h18"/>
        </svg>
        <div class="empty-title">Google Agenda não conectada</div>
        <div class="empty-sub">Defina <span class="mono-inline">GCAL_ICS_URL</span> no arquivo <span class="mono-inline">.env</span> local ou nos Secrets do GitHub para exibir sua linha do tempo.</div>
      </div>
    `;
  } else if (groups.length === 0) {
    agendaBodyHtml = `
      <div class="empty-state">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#444444" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M20 6 9 17l-5-5"/>
        </svg>
        <div class="empty-title">Agenda livre</div>
        <div class="empty-sub">Nenhum compromisso nos próximos ${AGENDA_DAYS} dias.</div>
      </div>
    `;
  } else {
    agendaBodyHtml = groups
      .map((group) => {
        const itemsHtml = group.items
          .map((ev) => {
            const timeHtml = ev.allDay
              ? `<span class="tl-allday">DIA TODO</span>`
              : `<div class="tl-start">${escapeHtml(ev.startTime)}</div>
                 <div class="tl-end">${escapeHtml(ev.endTime)}</div>`;
            const locHtml = ev.location
              ? `<div class="tl-loc">${escapeHtml(ev.location)}</div>`
              : '';
            const rowClasses = [
              'tl-row',
              ev.isPast ? 'is-past' : '',
              ev.isNow ? 'is-now' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return `
              <div class="${rowClasses}">
                <div class="tl-time">${timeHtml}</div>
                <div class="tl-axis">
                  <span class="tl-dot"></span>
                </div>
                <div class="tl-body">
                  <div class="tl-title">${escapeHtml(ev.summary)}</div>
                  ${locHtml}
                </div>
              </div>
            `;
          })
          .join('');

        return `
          <div class="tl-group">
            <div class="tl-day-row">
              <span class="tl-day-badge ${group.isToday ? 'is-today' : ''}">${escapeHtml(group.label)}</span>
              <span class="tl-day-rule"></span>
            </div>
            <div class="tl-items">${itemsHtml}</div>
          </div>
        `;
      })
      .join('');

    if (hiddenCount > 0) {
      agendaBodyHtml += `
        <div class="tl-more">+ ${hiddenCount} outro${hiddenCount > 1 ? 's' : ''} compromisso${hiddenCount > 1 ? 's' : ''} nos próximos ${AGENDA_DAYS} dias</div>
      `;
    }
  }

  const countLabel = calendar.configured
    ? `${calendar.events.length} ${calendar.events.length === 1 ? 'evento' : 'eventos'} · ${AGENDA_DAYS}d`
    : 'Aguardando .ics';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }

  html, body {
    width: ${WIDTH}px;
    height: ${HEIGHT}px;
    overflow: hidden;
    background: #FFFFFF;
    color: #111111;
    font-family: "Inter", "DejaVu Sans", "Liberation Sans", sans-serif;
    -webkit-font-smoothing: antialiased;
  }

  .mono {
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    font-variant-numeric: tabular-nums;
  }

  .canvas {
    width: ${WIDTH}px;
    height: ${HEIGHT}px;
    padding: 22px 28px 16px 28px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    background: #FFFFFF;
  }

  .bento-card {
    background: #EFEFEF;
    border-radius: 24px;
  }

  /* ---- 1. Hero Card Invertido (#111111) ---- */
  .hero {
    background: #111111;
    color: #FFFFFF;
    border-radius: 28px;
    padding: 24px 32px 22px 32px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .hero-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
  }

  .hero-date {
    font-size: 32px;
    font-weight: 600;
    letter-spacing: -0.5px;
    color: #FFFFFF;
    line-height: 1.15;
  }

  .hero-location {
    margin-top: 8px;
    font-size: 18px;
    font-weight: 600;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: #B8B8B8;
  }

  .hero-main {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .hero-temp-group {
    display: flex;
    align-items: center;
    gap: 28px;
  }

  .hero-temp {
    font-size: 136px;
    font-weight: 800;
    line-height: 0.86;
    letter-spacing: -6px;
    color: #FFFFFF;
  }

  .hero-cond-block {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .hero-desc {
    font-size: 36px;
    font-weight: 600;
    color: #FFFFFF;
    line-height: 1.1;
  }

  .hero-feels {
    font-size: 22px;
    font-weight: 400;
    color: #C4C4C4;
  }

  .hero-metrics {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 16px;
    width: 100%;
  }

  .hero-metric {
    background: #222222;
    border-radius: 18px;
    padding: 13px 20px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .hm-label {
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: #B4B4B4;
  }

  .hm-val {
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    font-size: 34px;
    font-weight: 700;
    color: #FFFFFF;
    white-space: nowrap;
  }

  /* ---- 2. Gráfico 12 Horas ---- */
  .chart-card {
    padding: 16px 24px 10px 24px;
  }

  .card-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }

  .card-kicker {
    font-size: 18px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #333333;
  }

  .chart-legend {
    display: flex;
    align-items: center;
    gap: 20px;
    font-size: 16px;
    font-weight: 500;
    color: #444444;
  }

  .legend-item {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .legend-line {
    width: 20px;
    height: 3.5px;
    border-radius: 2px;
    background: #111111;
    display: inline-block;
  }

  .legend-bar {
    width: 14px;
    height: 14px;
    border-radius: 3px;
    background: #C4C4C4;
    display: inline-block;
  }

  .chart-empty {
    padding: 40px 0;
    text-align: center;
    color: #666666;
    font-size: 18px;
  }

  /* ---- 3. Previsão 3 Dias ---- */
  .forecast-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 16px;
  }

  .forecast-card {
    padding: 16px 22px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .fc-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .fc-day {
    font-size: 24px;
    font-weight: 700;
    color: #111111;
  }

  .fc-rain {
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    font-size: 19px;
    font-weight: 600;
    color: #444444;
  }

  .fc-bottom {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .fc-temps {
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    display: flex;
    align-items: baseline;
    gap: 12px;
  }

  .fc-max {
    font-size: 38px;
    font-weight: 700;
    color: #111111;
  }

  .fc-min {
    font-size: 27px;
    font-weight: 500;
    color: #555555;
  }

  /* ---- 4. Agenda Estilo Timeline ---- */
  .agenda-card {
    flex: 1;
    padding: 20px 28px 16px 28px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .agenda-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;
  }

  .agenda-title {
    font-size: 25px;
    font-weight: 700;
    letter-spacing: -0.4px;
    color: #111111;
  }

  .agenda-pill {
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    font-size: 13px;
    font-weight: 600;
    color: #333333;
    background: #E0E0E0;
    border-radius: 999px;
    padding: 6px 14px;
  }

  .timeline {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 10px;
    overflow: hidden;
  }

  .tl-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .tl-day-row {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 2px;
  }

  .tl-day-badge {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    padding: 5px 13px;
    border-radius: 999px;
    background: #DCDCDC;
    color: #222222;
    flex-shrink: 0;
  }

  .tl-day-badge.is-today {
    background: #111111;
    color: #FFFFFF;
  }

  .tl-day-rule {
    flex: 1;
    height: 1px;
    background: #D4D4D4;
  }

  .tl-items {
    display: flex;
    flex-direction: column;
  }

  .tl-row {
    display: flex;
    align-items: stretch;
    min-height: 46px;
  }

  .tl-time {
    width: 110px;
    flex-shrink: 0;
    padding: 5px 18px 6px 0;
    text-align: right;
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }

  .tl-start {
    font-size: 19px;
    font-weight: 700;
    color: #111111;
    line-height: 1.15;
  }

  .tl-end {
    font-size: 13px;
    font-weight: 500;
    color: #666666;
    margin-top: 2px;
  }

  .tl-allday {
    display: inline-block;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    background: #111111;
    color: #FFFFFF;
    border-radius: 8px;
    padding: 4px 8px;
    text-align: center;
  }

  .tl-axis {
    width: 24px;
    flex-shrink: 0;
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .tl-axis::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: 2px;
    transform: translateX(-50%);
    background: #C6C6C6;
  }

  .tl-row:first-child .tl-axis::before {
    top: 50%;
  }

  .tl-row:last-child .tl-axis::before {
    bottom: 50%;
  }

  .tl-row:only-child .tl-axis::before {
    display: none;
  }

  .tl-dot {
    position: relative;
    z-index: 1;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #111111;
    box-shadow: 0 0 0 4px #EFEFEF;
  }

  .tl-row.is-now .tl-dot {
    width: 12px;
    height: 12px;
    background: #111111;
    box-shadow: 0 0 0 3px #EFEFEF, 0 0 0 5px #111111;
  }

  .tl-row.is-past .tl-dot {
    background: #EFEFEF;
    border: 2px solid #888888;
    box-shadow: 0 0 0 3px #EFEFEF;
  }

  .tl-body {
    flex: 1;
    min-width: 0;
    padding: 5px 0 6px 18px;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }

  .tl-title {
    font-size: 21px;
    font-weight: 600;
    color: #111111;
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tl-loc {
    margin-top: 2px;
    font-size: 15px;
    font-weight: 400;
    color: #666666;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tl-row.is-past .tl-title,
  .tl-row.is-past .tl-start,
  .tl-row.is-past .tl-end {
    color: #777777;
    text-decoration: line-through;
  }

  .tl-more {
    margin-top: auto;
    padding-top: 10px;
    text-align: center;
    font-size: 15px;
    font-weight: 500;
    color: #555555;
  }

  .empty-state {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: 12px;
    padding: 20px 60px;
  }

  .empty-title {
    font-size: 22px;
    font-weight: 600;
    color: #222222;
  }

  .empty-sub {
    font-size: 16px;
    font-weight: 400;
    line-height: 1.5;
    color: #666666;
    max-width: 620px;
  }

  .mono-inline {
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    font-size: 14px;
    font-weight: 600;
    color: #222222;
    background: #E2E2E2;
    padding: 2px 7px;
    border-radius: 6px;
  }

  /* ---- 5. Rodapé com Controles de Luz ---- */
  .footer-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding-top: 2px;
  }

  .light-btn {
    width: 210px;
    height: 62px;
    background: #E8E8E8;
    border-radius: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    color: #111111;
    flex-shrink: 0;
  }

  .light-btn-sign {
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    font-size: 30px;
    font-weight: 700;
    line-height: 1;
  }

  .light-btn-label {
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #333333;
  }

  .footer-center {
    flex: 1;
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
  }

  .footer-time {
    font-size: 16px;
    font-weight: 500;
    color: #555555;
    letter-spacing: 0.02em;
  }

  .footer-hint {
    font-size: 13px;
    font-weight: 500;
    color: #777777;
    letter-spacing: 0.04em;
  }
</style>
</head>
<body>
  <div class="canvas">
    <!-- Hero Card Invertido -->
    <section class="hero">
      <div class="hero-top">
        <div>
          <div class="hero-date">${escapeHtml(formatHeaderDate(now))}</div>
          <div class="hero-location">${escapeHtml(LOCATION_NAME)}</div>
        </div>
        ${getWeatherSvg(weather.icon, { isDay: weather.isDay, size: 108, color: '#FFFFFF', bg: '#111111' })}
      </div>

      <div class="hero-main">
        <div class="hero-temp-group">
          <div class="hero-temp">${weather.temp}°</div>
          <div class="hero-cond-block">
            <div class="hero-desc">${escapeHtml(weather.description)}</div>
            <div class="hero-feels">Sensação ${weather.feelsLike}°</div>
          </div>
        </div>

        <div class="hero-metrics">
          <div class="hero-metric">
            <span class="hm-label">Máx / Mín</span>
            <span class="hm-val">${weather.max}° / ${weather.min}°</span>
          </div>
          <div class="hero-metric">
            <span class="hm-label">Umidade</span>
            <span class="hm-val">${weather.humidity}%</span>
          </div>
          <div class="hero-metric">
            <span class="hm-label">Chuva</span>
            <span class="hm-val">${weather.rainProb}%</span>
          </div>
        </div>
      </div>
    </section>

    <!-- Gráfico 12h -->
    <section class="bento-card chart-card">
      <div class="card-header">
        <span class="card-kicker">Próximas 12 horas</span>
        <div class="chart-legend">
          <span class="legend-item"><span class="legend-line"></span>Temperatura</span>
          <span class="legend-item"><span class="legend-bar"></span>Prob. chuva</span>
        </div>
      </div>
      ${buildHourlyChartSvg(weather.hourly)}
    </section>

    <!-- Previsão 3 dias -->
    <section class="forecast-grid">
      ${forecastHtml}
    </section>

    <!-- Agenda Timeline -->
    <section class="bento-card agenda-card">
      <div class="agenda-header">
        <div class="agenda-title">Agenda</div>
        <div class="agenda-pill">${escapeHtml(countLabel)}</div>
      </div>
      <div class="timeline">
        ${agendaBodyHtml}
      </div>
    </section>

    <!-- Rodapé com botões de brilho (- / liga-desliga / +) -->
    <footer class="footer-bar">
      <div class="light-btn">
        <span class="light-btn-sign">−</span>
        <span class="light-btn-label">Luz</span>
      </div>
      <div class="footer-center">
        <span class="footer-time">Última atualização às <span class="mono">${escapeHtml(nowParts.timeStr)}</span></span>
        <span class="footer-hint">Toque no centro para ligar/apagar</span>
      </div>
      <div class="light-btn">
        <span class="light-btn-label">Luz</span>
        <span class="light-btn-sign">+</span>
      </div>
    </footer>
  </div>
</body>
</html>`;
}

// ---------- Pipeline principal ----------

async function main() {
  const now = new Date();
  console.log(`[dashboard] Gerando imagem Bento Grid em ${TIMEZONE} (${now.toISOString()})...`);

  const [weather, calendar] = await Promise.all([
    fetchWeather(now),
    fetchCalendarEvents(now),
  ]);

  console.log(
    `[dashboard] Clima (${LOCATION_NAME}): ${weather.temp}°C, ${weather.description}, Máx ${weather.max}°/Mín ${weather.min}°, Umidade ${weather.humidity}%, Chuva ${weather.rainProb}% (${weather.hourly.length}h carregadas)`
  );

  if (calendar.configured) {
    console.log(`[dashboard] Agenda: ${calendar.events.length} evento(s) nos próximos ${AGENDA_DAYS} dias.`);
  } else {
    console.warn('[dashboard] AVISO: GCAL_ICS_URL não definida; gerando layout sem compromissos.');
  }

  const html = buildHtml({ now, weather, calendar });

  const browser = await chromium.launch({ headless: true });
  let screenshotBuffer;
  try {
    const page = await browser.newPage({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: 1,
    });
    await page.setContent(html, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready).catch(() => {});
    screenshotBuffer = await page.screenshot({
      type: 'png',
      fullPage: false,
    });
  } finally {
    await browser.close();
  }

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });

  await sharp(screenshotBuffer)
    .resize(WIDTH, HEIGHT, { fit: 'cover' })
    .removeAlpha()
    .toColourspace('b-w')
    .png({ compressionLevel: 9, palette: false })
    .toFile(OUTPUT_PATH);

  const meta = await sharp(OUTPUT_PATH).metadata();
  console.log(
    `[dashboard] Salvo em ${OUTPUT_PATH} (${meta.width}x${meta.height}, space=${meta.space}, channels=${meta.channels}, hasAlpha=${meta.hasAlpha}, depth=${meta.depth})`
  );

  if (
    meta.width !== WIDTH ||
    meta.height !== HEIGHT ||
    meta.hasAlpha ||
    meta.channels !== 1
  ) {
    throw new Error(`Formato inválido para eips: ${JSON.stringify(meta)}`);
  }
}

main().catch((err) => {
  console.error('[dashboard] Erro fatal:', err);
  process.exit(1);
});
