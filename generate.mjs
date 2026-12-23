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
const LAT = Number(process.env.LAT || -23.5015);
const LON = Number(process.env.LON || -47.4526);
const LOCATION_NAME = process.env.LOCATION_NAME || 'Sorocaba, SP';
const TIMEZONE = process.env.TZ || 'America/Sao_Paulo';
const GCAL_ICS_URL = (process.env.GCAL_ICS_URL || '').trim();
const FORECAST_DAYS = 7;
const AGENDA_DAYS = 7;
const MAX_EVENTS = 5;
const PUBLIC_DIR = path.join(__dirname, 'public');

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

// ---------- Clima (Open-Meteo + gráfico 12h + 6 dias + vento/UV/sol) ----------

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

function getWeatherSvg(
  iconType,
  { isDay = 1, size = 96, color = '#111111', bg = 'none' } = {}
) {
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

function getDropletSvg(size = 16, color = '#444444') {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:inline-block;vertical-align:-2px;"><path d="M12 2.7 6.3 10.6a7 7 0 1 0 11.4 0L12 2.7Z"/></svg>`;
}

function buildHourlyChartSvg(hourly, height = 216) {
  if (!hourly || hourly.length === 0) {
    return `<div class="chart-empty">Dados horários indisponíveis</div>`;
  }

  const W = 948;
  const H = height;
  const padL = 36;
  const padR = 36;
  const padTop = 36;
  const chartBottom = H - 58;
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

  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${chartBottom} L ${pts[0].x.toFixed(1)} ${chartBottom} Z`;

  const gridYs = [padTop + 10, padTop + chartH * 0.5, chartBottom];
  const gridSvg = gridYs
    .map(
      (y, idx) =>
        `<line x1="${padL - 12}" y1="${y.toFixed(1)}" x2="${W - padR + 12}" y2="${y.toFixed(1)}" stroke="${idx === 2 ? '#C8C8C8' : '#DDDDDD'}" stroke-width="${idx === 2 ? 1.5 : 1}" ${idx < 2 ? 'stroke-dasharray="4 6"' : ''}/>`
    )
    .join('');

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

  const hourY = chartBottom + 27;
  const rainY = chartBottom + 50;

  const nodesSvg = pts
    .map((p) => {
      const labelY = Math.max(22, p.y - 15);
      return `
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="6" fill="#111111" stroke="#EFEFEF" stroke-width="2.8"/>
        <text x="${p.x.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" font-family="'JetBrains Mono', monospace" font-size="20" font-weight="700" fill="#111111">${p.temp}°</text>
        <text x="${p.x.toFixed(1)}" y="${hourY}" text-anchor="middle" font-family="'JetBrains Mono', monospace" font-size="18" font-weight="700" fill="#222222">${escapeHtml(p.hourLabel)}</text>
        <text x="${p.x.toFixed(1)}" y="${rainY}" text-anchor="middle" font-family="'JetBrains Mono', monospace" font-size="16" font-weight="500" fill="#555555">${p.rainProb}%</text>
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

// A mediana destes modelos errou menos que o modelo padrão da Open-Meteo na comparação com
// medições da região (92 dias): máxima 1,4° contra 1,9°; mínima 0,6° contra 0,8°.
const WEATHER_MODELS = [
  'ecmwf_ifs',
  'ecmwf_aifs025_single',
  'gfs_seamless',
  'icon_seamless',
  'ukmo_seamless',
  'gem_seamless',
];
const ICON_SEVERITY = ['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'storm'];
const DAY_PERIODS = [
  { label: 'Manhã', from: 6, to: 11, isDay: 1 },
  { label: 'Tarde', from: 12, to: 17, isDay: 1 },
  { label: 'Noite', from: 18, to: 23, isDay: 0 },
];

/** Valores de um campo em todos os modelos (sem sufixo quando a consulta usa o modo padrão) */
function modelValues(block, field, i) {
  return [field, ...WEATHER_MODELS.map((m) => `${field}_${m}`)]
    .map((key) => block?.[key]?.[i])
    .filter((v) => typeof v === 'number');
}

function medianOf(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const median = (block, field, i) => medianOf(modelValues(block, field, i));
const rounded = (v) => (v === null ? '--' : Math.round(v));

const severity = (code) => ICON_SEVERITY.indexOf(describeWeatherCode(code).icon);

/** Condição "do meio" entre os códigos, por gravidade; no empate, a mais grave */
function middleCondition(codes) {
  if (!codes.length) return { label: 'Sem dados', icon: 'cloudy' };
  const sorted = [...codes].sort((a, b) => severity(a) - severity(b) || a - b);
  return describeWeatherCode(sorted[Math.floor(sorted.length / 2)]);
}

function summarizePeriod(hourly, dateKey, { label, from, to, isDay }) {
  const start = hourly.time.indexOf(`${dateKey}T${String(from).padStart(2, '0')}:00`);
  const hours = start < 0 ? [] : Array.from({ length: to - from + 1 }, (_, k) => start + k);
  const values = (field) => hours.map((i) => median(hourly, field, i)).filter((v) => v !== null);
  const temps = values('temperature_2m');
  const probs = values('precipitation_probability');
  // Pior condição do período em cada modelo; depois, a do meio entre os modelos
  const worst = ['weather_code', ...WEATHER_MODELS.map((m) => `weather_code_${m}`)]
    .map((key) => hours.map((i) => hourly[key]?.[i]).filter((v) => typeof v === 'number'))
    .filter((codes) => codes.length)
    .map((codes) => codes.reduce((a, b) => (severity(b) > severity(a) ? b : a)));
  return {
    label,
    isDay,
    icon: middleCondition(worst).icon,
    temp: temps.length ? Math.round(temps.reduce((a, b) => a + b, 0) / temps.length) : '--',
    rainProb: probs.length ? Math.round(Math.max(...probs)) : '--',
  };
}

async function requestForecast(models) {
  const params = new URLSearchParams({
    latitude: String(LAT),
    longitude: String(LON),
    current:
      'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,is_day,wind_speed_10m',
    hourly: 'temperature_2m,relative_humidity_2m,precipitation_probability,weather_code',
    daily:
      'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,uv_index_max,sunrise,sunset',
    timezone: TIMEZONE,
    forecast_days: String(FORECAST_DAYS),
  });
  if (models) params.set('models', models.join(','));

  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, {
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Open-Meteo retornou HTTP ${res.status}`);
  return res.json();
}

async function fetchWeather(now) {
  let data;
  try {
    data = await requestForecast(WEATHER_MODELS);
  } catch (err) {
    console.warn(`[dashboard] Modelos combinados indisponíveis (${err.message}); usando o padrão.`);
    data = await requestForecast(null);
  }
  const { daily, hourly: hours, current } = data;
  const currentInfo = describeWeatherCode(current?.weather_code ?? 3);

  const forecast6 = daily.time.slice(1, 7).map((dateKey, idx) => {
    const i = idx + 1;
    const { label, icon } = middleCondition(modelValues(daily, 'weather_code', i));
    const rainMm = median(daily, 'precipitation_sum', i);
    const humidity = hours.time
      .map((t, h) => (t.startsWith(dateKey) ? median(hours, 'relative_humidity_2m', h) : null))
      .filter((v) => v !== null);
    return {
      dateKey,
      icon,
      description: label,
      max: rounded(median(daily, 'temperature_2m_max', i)),
      min: rounded(median(daily, 'temperature_2m_min', i)),
      rainProb: rounded(median(daily, 'precipitation_probability_max', i)),
      rainMm: rainMm === null ? '--' : rainMm.toFixed(rainMm < 10 ? 1 : 0).replace('.', ','),
      wind: rounded(median(daily, 'wind_speed_10m_max', i)),
      gust: rounded(median(daily, 'wind_gusts_10m_max', i)),
      uv: rounded(median(daily, 'uv_index_max', i)),
      humidity: humidity.length
        ? Math.round(humidity.reduce((a, b) => a + b, 0) / humidity.length)
        : '--',
      periods: DAY_PERIODS.map((period) => summarizePeriod(hours, dateKey, period)),
    };
  });

  const nowParts = getDateParts(now);
  const currentHour = `${nowParts.dateKey}T${String(nowParts.hour).padStart(2, '0')}:00`;
  const startIdx = Math.max(0, hours.time.indexOf(currentHour));
  const hourly = hours.time
    .slice(startIdx, startIdx + 12)
    .map((iso, k) => ({
      hourLabel: `${iso.slice(11, 13)}h`,
      temp: median(hours, 'temperature_2m', startIdx + k),
      rainProb: Math.round(median(hours, 'precipitation_probability', startIdx + k) ?? 0),
    }))
    .filter((h) => h.temp !== null)
    .map((h) => ({ ...h, temp: Math.round(h.temp) }));

  // O nascer e o pôr do sol não dependem do modelo
  const sunTime = (field) =>
    (daily[field] ?? daily[`${field}_${WEATHER_MODELS[0]}`])?.[0]?.slice(11, 16) || '--:--';

  return {
    temp: Math.round(current?.temperature_2m ?? 0),
    feelsLike: Math.round(current?.apparent_temperature ?? 0),
    humidity: Math.round(current?.relative_humidity_2m ?? 0),
    windSpeed: Math.round(current?.wind_speed_10m ?? 0),
    isDay: current?.is_day ?? 1,
    description: currentInfo.label,
    icon: currentInfo.icon,
    max: rounded(median(daily, 'temperature_2m_max', 0)),
    min: rounded(median(daily, 'temperature_2m_min', 0)),
    rainProb: rounded(median(daily, 'precipitation_probability_max', 0)),
    uvMax: rounded(median(daily, 'uv_index_max', 0)),
    sunrise: sunTime('sunrise'),
    sunset: sunTime('sunset'),
    forecast6,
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
      monthEvents: [],
      eventsByDay: new Map(),
      error: null,
    };
  }

  const res = await fetch(GCAL_ICS_URL, {
    signal: AbortSignal.timeout(20000),
    headers: { 'User-Agent': 'Kindle-EInk-Dashboard/3.1' },
  });
  if (!res.ok) {
    throw new Error(`Google Calendar ICS retornou HTTP ${res.status}`);
  }
  const icsText = await res.text();
  const parsed = ical.sync.parseICS(icsText);

  const nowParts = getDateParts(now);
  const todayKey = nowParts.dateKey;
  const year = nowParts.year;
  const month = nowParts.month; // 1..12
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const monthStartKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
  const monthEndKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;
  const weekAheadKey = addDaysToDateKey(todayKey, AGENDA_DAYS - 1);
  const fetchEndKey = monthEndKey > weekAheadKey ? monthEndKey : weekAheadKey;

  // Janela ampla em UTC cobrindo todo o mês atual + folga de fuso
  const rangeStart = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0) - 48 * 3600 * 1000);
  const [ey, em, ed] = fetchEndKey.split('-').map(Number);
  const rangeEnd = new Date(Date.UTC(ey, em - 1, ed, 23, 59, 59) + 48 * 3600 * 1000);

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

        let curKey = startKey < monthStartKey ? monthStartKey : startKey;
        const limitKey =
          lastInclusiveKey > fetchEndKey ? fetchEndKey : lastInclusiveKey;

        while (curKey <= limitKey) {
          normalized.push({
            dateKey: curKey,
            allDay: true,
            startTime: '00:00',
            endTime: '23:59',
            sortKey: `${curKey}T00:00`,
            isPast: curKey < todayKey,
            isNow: curKey === todayKey,
            summary: String(inst.summary).trim(),
          });
          curKey = addDaysToDateKey(curKey, 1);
        }
      } else {
        const sParts = getDateParts(inst.start);
        const eParts = getDateParts(inst.end || inst.start);
        const dateKey = sParts.dateKey;

        if (dateKey < monthStartKey || dateKey > fetchEndKey) continue;

        const isPast =
          dateKey < todayKey ||
          (dateKey === todayKey &&
            inst.end instanceof Date &&
            inst.end.getTime() < now.getTime());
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

  const monthEvents = deduped.filter(
    (ev) => ev.dateKey >= monthStartKey && ev.dateKey <= monthEndKey
  );
  const upcomingEvents = deduped.filter((ev) => ev.dateKey >= todayKey);

  const eventsByDay = new Map();
  for (const ev of monthEvents) {
    if (!eventsByDay.has(ev.dateKey)) eventsByDay.set(ev.dateKey, []);
    eventsByDay.get(ev.dateKey).push(ev);
  }

  return {
    configured: true,
    events: upcomingEvents,
    monthEvents,
    eventsByDay,
    error: null,
  };
}

// ---------- Componentes compartilhados (Abas no topo + Barra de Luz no rodapé) ----------

const SHARED_CSS = `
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
    padding: 18px 28px 16px 28px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    background: #FFFFFF;
    position: relative;
  }

  .bento-card {
    background: #EFEFEF;
    border-radius: 24px;
  }

  /* ---- Barra de Abas no Topo (posição fixa nas 3 telas: Y <= 120) ---- */
  .tab-bar {
    height: 60px;
    background: #E8E8E8;
    border-radius: 18px;
    padding: 5px;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    flex-shrink: 0;
  }

  .tab-bar.on-photo {
    background: rgba(255, 255, 255, 0.88);
  }

  .tab-item {
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 14px;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: #444444;
  }

  .tab-item.active {
    background: #111111;
    color: #FFFFFF;
  }

  /* ---- Rodapé com Controles de Luz (posição fixa nas 3 telas: Y >= 1280) ---- */
  .footer-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-shrink: 0;
  }

  .light-btn {
    width: 210px;
    height: 60px;
    background: #E8E8E8;
    border-radius: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    color: #111111;
    flex-shrink: 0;
  }

  .light-btn.on-photo {
    background: rgba(255, 255, 255, 0.90);
  }

  .cor-btn {
    width: 150px;
    height: 60px;
    background: #E8E8E8;
    border-radius: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: #222222;
    flex-shrink: 0;
  }

  .cor-btn.on-photo {
    background: rgba(255, 255, 255, 0.90);
  }

  /* ---- Chave Visão Geral / Dia (Tela Inteira) no Clima Tempo (Y=1298..1354) ---- */
  .weather-switch {
    height: 54px;
    background: #E8E8E8;
    border-radius: 18px;
    padding: 5px;
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
    flex-shrink: 0;
  }

  .ws-item {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border-radius: 14px;
    font-size: 17px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: #444444;
  }

  .ws-item.active {
    background: #111111;
    color: #FFFFFF;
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
    gap: 2px;
  }

  .footer-center.on-photo {
    background: rgba(17, 17, 17, 0.72);
    border-radius: 18px;
    height: 60px;
    padding: 0 16px;
  }

  .footer-time {
    font-size: 16px;
    font-weight: 500;
    color: #555555;
  }

  .footer-hint {
    font-size: 13px;
    font-weight: 500;
    color: #777777;
  }

  .footer-center.on-photo .footer-time {
    color: #FFFFFF;
  }

  .footer-center.on-photo .footer-hint {
    color: #D4D4D4;
  }

  /* ---- Hero Card Invertido (#111111) ---- */
  .hero {
    background: #111111;
    color: #FFFFFF;
    border-radius: 28px;
    padding: 22px 30px 20px 30px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .hero-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
  }

  .hero-date {
    font-size: 30px;
    font-weight: 600;
    letter-spacing: -0.5px;
    color: #FFFFFF;
    line-height: 1.15;
  }

  .hero-location {
    margin-top: 6px;
    font-size: 17px;
    font-weight: 600;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: #B8B8B8;
  }

  .hero-main {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .hero-temp-group {
    display: flex;
    align-items: center;
    gap: 26px;
  }

  .hero-temp {
    font-size: 128px;
    font-weight: 800;
    line-height: 0.86;
    letter-spacing: -6px;
    color: #FFFFFF;
  }

  .hero-cond-block {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .hero-desc {
    font-size: 34px;
    font-weight: 600;
    color: #FFFFFF;
    line-height: 1.1;
  }

  .hero-feels {
    font-size: 21px;
    font-weight: 400;
    color: #C4C4C4;
  }

  .hero-metrics {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 14px;
    width: 100%;
  }

  .hero-metric {
    background: #222222;
    border-radius: 18px;
    padding: 12px 18px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .hm-label {
    font-size: 15px;
    font-weight: 600;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: #B4B4B4;
  }

  .hm-val {
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    font-size: 32px;
    font-weight: 700;
    color: #FFFFFF;
    white-space: nowrap;
  }

  /* ---- Gráfico 12h ---- */
  .card-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }

  .card-kicker {
    font-size: 17px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #333333;
  }

  .chart-legend {
    display: flex;
    align-items: center;
    gap: 20px;
    font-size: 15px;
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

  /* ---- Previsão 3 Dias / 6 Dias ---- */
  .forecast-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 14px;
  }

  .forecast-card {
    padding: 14px 20px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .fc-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .fc-day {
    font-size: 22px;
    font-weight: 700;
    color: #111111;
  }

  .fc-rain {
    font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
    font-size: 18px;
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
    gap: 10px;
  }

  .fc-max {
    font-size: 36px;
    font-weight: 700;
    color: #111111;
  }

  .fc-min {
    font-size: 25px;
    font-weight: 500;
    color: #555555;
  }
`;

function renderTabBar(activeTab, onPhoto = false) {
  const cls = onPhoto ? 'tab-bar on-photo' : 'tab-bar';
  return `
    <nav class="${cls}">
      <div class="tab-item ${activeTab === 'agenda' ? 'active' : ''}">Agenda</div>
      <div class="tab-item ${activeTab === 'weather' ? 'active' : ''}">Clima Tempo</div>
      <div class="tab-item ${activeTab === 'ar' ? 'active' : ''}">Ar-condicionado</div>
    </nav>
  `;
}

function renderWeatherViewToggle(activeView = 'overview') {
  return `
    <div class="weather-switch">
      <div class="ws-item ${activeView === 'overview' ? 'active' : ''}">Visão Geral</div>
      <div class="ws-item ${activeView === 'day' ? 'active' : ''}">Hoje · Tela Inteira</div>
    </div>
  `;
}

function renderFooterBar(timeStr, onPhoto = false) {
  const btnCls = onPhoto ? 'light-btn on-photo' : 'light-btn';
  const corCls = onPhoto ? 'cor-btn on-photo' : 'cor-btn';
  const midCls = onPhoto ? 'footer-center on-photo' : 'footer-center';
  return `
    <footer class="footer-bar">
      <div class="${btnCls}">
        <span class="light-btn-sign">−</span>
        <span class="light-btn-label">Luz</span>
      </div>
      <div class="${corCls}">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9.5" fill="none" stroke="#222222" stroke-width="2.4"/>
          <path d="M12 2.5 A9.5 9.5 0 0 0 12 21.5 Z" fill="#222222"/>
        </svg>
        <span class="light-btn-label">Cor</span>
      </div>
      <div class="${corCls}" style="width: 140px">
        <span class="light-btn-label">Sair</span>
      </div>
      <div class="${midCls}">
        <span class="footer-time">Atualizado às <span class="mono">${escapeHtml(timeStr)}</span></span>
        <span class="footer-hint">Toque: liga/apaga a luz</span>
      </div>
      <div class="${btnCls}">
        <span class="light-btn-label">Luz</span>
        <span class="light-btn-sign">+</span>
      </div>
    </footer>
  `;
}

function wrapDocument(extraCss, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
${SHARED_CSS}
${extraCss}
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

// ---------- Tela 1: Agenda Mensal Completa (dashboard.png) ----------

function buildAgendaHtml({ now, calendar }) {
  const nowParts = getDateParts(now);
  const todayKey = nowParts.dateKey;
  const tomorrowKey = addDaysToDateKey(todayKey, 1);
  const year = nowParts.year;
  const month = nowParts.month; // 1..12

  const monthName = capitalize(
    new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'UTC',
      month: 'long',
    }).format(new Date(Date.UTC(year, month - 1, 15)))
  );

  // Calcula grade completa do mês (Domingo a Sábado)
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Dom..6=Sáb
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prevMonthDays = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
  const totalCells = Math.ceil((firstDow + daysInMonth) / 7) * 7;
  const numWeeks = totalCells / 7;

  const eventsByDay = calendar.eventsByDay || new Map();

  const cellsHtml = [];
  for (let i = 0; i < totalCells; i++) {
    let cellDay;
    let inMonth = true;
    let dateKey = '';

    if (i < firstDow) {
      cellDay = prevMonthDays - firstDow + i + 1;
      inMonth = false;
    } else if (i >= firstDow + daysInMonth) {
      cellDay = i - (firstDow + daysInMonth) + 1;
      inMonth = false;
    } else {
      cellDay = i - firstDow + 1;
      dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(cellDay).padStart(2, '0')}`;
    }

    const isToday = inMonth && dateKey === todayKey;
    const isPastDay = inMonth && dateKey < todayKey;
    const dayEvents = inMonth ? eventsByDay.get(dateKey) || [] : [];

    const maxChips = numWeeks >= 6 ? 1 : 2;
    const chips = dayEvents
      .slice(0, maxChips)
      .map((ev) => {
        const prefix = ev.allDay ? '' : `${ev.startTime} `;
        const chipCls = isToday ? 'cal-chip is-today' : 'cal-chip';
        return `<div class="${chipCls}">${escapeHtml(prefix + ev.summary)}</div>`;
      })
      .join('');

    const moreHtml =
      dayEvents.length > maxChips
        ? `<div class="cal-more">+${dayEvents.length - maxChips}</div>`
        : '';

    const cellClasses = [
      'cal-cell',
      !inMonth ? 'is-out' : '',
      isToday ? 'is-today' : '',
      isPastDay ? 'is-past' : '',
      dayEvents.length > 0 ? 'has-events' : '',
    ]
      .filter(Boolean)
      .join(' ');

    cellsHtml.push(`
      <div class="${cellClasses}">
        <div class="cal-day-top">
          <span class="cal-num">${cellDay}</span>
          ${dayEvents.length > 0 && !isToday ? '<span class="cal-has-dot"></span>' : ''}
        </div>
        <div class="cal-chips">
          ${chips}
          ${moreHtml}
        </div>
      </div>
    `);
  }

  // Timeline inferior com os próximos compromissos do mês (e próximos dias)
  const upcomingList = calendar.events || [];
  const maxTimeline = 5;
  const visibleEvents = upcomingList.slice(0, maxTimeline);
  const hiddenCount = Math.max(0, upcomingList.length - visibleEvents.length);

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

  let agendaBodyHtml = '';
  if (!calendar.configured) {
    agendaBodyHtml = `
      <div class="empty-state">
        <div class="empty-title">Google Agenda não conectada</div>
        <div class="empty-sub">Defina <span class="mono-inline">GCAL_ICS_URL</span> no <span class="mono-inline">.env</span> ou GitHub Secrets.</div>
      </div>
    `;
  } else if (groups.length === 0) {
    agendaBodyHtml = `
      <div class="empty-state">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#444444" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M20 6 9 17l-5-5"/>
        </svg>
        <div class="empty-title">Agenda livre neste mês</div>
        <div class="empty-sub">Nenhum compromisso agendado a partir de hoje.</div>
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
                <div class="tl-axis"><span class="tl-dot"></span></div>
                <div class="tl-body">
                  <div class="tl-title">${escapeHtml(ev.summary)}</div>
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
        <div class="tl-more">+ ${hiddenCount} outro${hiddenCount > 1 ? 's' : ''} compromisso${hiddenCount > 1 ? 's' : ''} no mês</div>
      `;
    }
  }

  const monthTotal = (calendar.monthEvents || []).length;
  const monthBadge = calendar.configured
    ? `${monthTotal} ${monthTotal === 1 ? 'evento' : 'eventos'} no mês`
    : 'Aguardando .ics';

  const upcomingBadge = calendar.configured
    ? `${upcomingList.length} próximo${upcomingList.length === 1 ? '' : 's'}`
    : 'Offline';

  const extraCss = `
    /* ---- Cabeçalho do Mês (#111111) ---- */
    .month-hero {
      background: #111111;
      color: #FFFFFF;
      border-radius: 26px;
      padding: 22px 30px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
      flex-shrink: 0;
    }

    .mh-title {
      display: flex;
      align-items: baseline;
      gap: 14px;
      line-height: 1;
    }

    .mh-month {
      font-size: 46px;
      font-weight: 800;
      letter-spacing: -1px;
      color: #FFFFFF;
    }

    .mh-year {
      font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
      font-size: 36px;
      font-weight: 400;
      color: #A8A8A8;
    }

    .mh-sub {
      margin-top: 8px;
      font-size: 18px;
      font-weight: 500;
      color: #CCCCCC;
    }

    .mh-pill {
      background: #242424;
      color: #FFFFFF;
      font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
      font-size: 17px;
      font-weight: 600;
      padding: 12px 20px;
      border-radius: 16px;
      white-space: nowrap;
      flex-shrink: 0;
    }

    /* ---- Grade Mensal ---- */
    .calendar-card {
      padding: 18px 20px 20px 20px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      height: 675px;
      flex-shrink: 0;
    }

    .cal-weekdays {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 8px;
    }

    .cal-wd {
      text-align: center;
      font-size: 15px;
      font-weight: 800;
      letter-spacing: 0.1em;
      color: #444444;
      padding-bottom: 2px;
    }

    .cal-grid {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      grid-template-rows: repeat(${numWeeks}, 1fr);
      gap: 8px;
    }

    .cal-cell {
      background: #FFFFFF;
      border-radius: 14px;
      padding: 8px 8px 6px 8px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      overflow: hidden;
      min-width: 0;
    }

    .cal-cell.is-out {
      background: #E6E6E6;
    }

    .cal-cell.is-today {
      border: 3px solid #111111;
      padding: 6px 6px 5px 6px;
    }

    .cal-day-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .cal-num {
      font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
      font-size: 20px;
      font-weight: 700;
      color: #111111;
      line-height: 1;
    }

    .cal-cell.is-out .cal-num {
      color: #A8A8A8;
      font-weight: 500;
    }

    .cal-cell.is-past .cal-num {
      color: #8A8A8A;
      font-weight: 500;
    }

    .cal-cell.is-today .cal-num {
      background: #111111;
      color: #FFFFFF;
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 18px;
    }

    .cal-has-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #111111;
    }

    .cal-cell.is-past .cal-has-dot {
      background: #888888;
    }

    .cal-chips {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
      overflow: hidden;
    }

    .cal-chip {
      font-size: 12px;
      font-weight: 600;
      line-height: 1.25;
      color: #111111;
      background: #E4E4E4;
      border-radius: 6px;
      padding: 2px 5px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .cal-chip.is-today {
      background: #111111;
      color: #FFFFFF;
    }

    .cal-cell.is-past .cal-chip {
      background: #EFEFEF;
      color: #777777;
    }

    .cal-more {
      font-family: "JetBrains Mono", "DejaVu Sans Mono", monospace;
      font-size: 11px;
      font-weight: 700;
      color: #444444;
      padding-left: 3px;
    }

    /* ---- Timeline de Próximos Compromissos ---- */
    .agenda-card {
      flex: 1;
      padding: 18px 26px 14px 26px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .agenda-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 10px;
    }

    .agenda-title {
      font-size: 23px;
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
      padding: 5px 14px;
    }

    .timeline {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 8px;
      overflow: hidden;
    }

    .tl-group {
      display: flex;
      flex-direction: column;
      gap: 3px;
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
      padding: 4px 12px;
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
      min-height: 44px;
    }

    .tl-time {
      width: 108px;
      flex-shrink: 0;
      padding: 4px 16px 4px 0;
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

    .tl-row:first-child .tl-axis::before { top: 50%; }
    .tl-row:last-child .tl-axis::before { bottom: 50%; }
    .tl-row:only-child .tl-axis::before { display: none; }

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
      padding: 4px 0 4px 16px;
      display: flex;
      flex-direction: column;
      justify-content: center;
    }

    .tl-title {
      font-size: 21px;
      font-weight: 600;
      color: #111111;
      line-height: 1.2;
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
      padding-top: 6px;
      text-align: center;
      font-size: 14px;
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
      gap: 8px;
      padding: 12px 50px;
    }

    .empty-title { font-size: 21px; font-weight: 600; color: #222222; }
    .empty-sub { font-size: 15px; color: #666666; line-height: 1.45; }
    .mono-inline {
      font-family: "JetBrains Mono", monospace;
      font-size: 14px;
      font-weight: 600;
      background: #E2E2E2;
      padding: 2px 7px;
      border-radius: 6px;
    }
  `;

  const bodyHtml = `
    <div class="canvas">
      ${renderTabBar('agenda')}

      <section class="month-hero">
        <div>
          <div class="mh-title">
            <span class="mh-month">${escapeHtml(monthName)}</span>
            <span class="mh-year">${year}</span>
          </div>
          <div class="mh-sub">${escapeHtml(formatHeaderDate(now))}</div>
        </div>
        <div class="mh-pill">${escapeHtml(monthBadge)}</div>
      </section>

      <section class="bento-card calendar-card">
        <div class="cal-weekdays">
          <div class="cal-wd">DOM</div>
          <div class="cal-wd">SEG</div>
          <div class="cal-wd">TER</div>
          <div class="cal-wd">QUA</div>
          <div class="cal-wd">QUI</div>
          <div class="cal-wd">SEX</div>
          <div class="cal-wd">SÁB</div>
        </div>
        <div class="cal-grid">
          ${cellsHtml.join('')}
        </div>
      </section>

      <section class="bento-card agenda-card">
        <div class="agenda-header">
          <div class="agenda-title">Próximos compromissos</div>
          <div class="agenda-pill">${escapeHtml(upcomingBadge)}</div>
        </div>
        <div class="timeline">
          ${agendaBodyHtml}
        </div>
      </section>

      ${renderFooterBar(nowParts.timeStr)}
    </div>
  `;

  return wrapDocument(extraCss, bodyHtml);
}

// ---------- Tela 2: Somente Clima Tempo Completo (weather.png) ----------

function buildWeatherOnlyHtml({ now, weather }) {
  const nowParts = getDateParts(now);
  const todayKey = nowParts.dateKey;
  const tomorrowKey = addDaysToDateKey(todayKey, 1);
  const bg = '#EFEFEF';

  const daysHtml = weather.forecast6
    .map((day) => {
      const [, month, date] = day.dateKey.split('-');
      const weekday = formatShortDay(day.dateKey, todayKey, tomorrowKey).split(' ')[0];
      const periodsHtml = day.periods
        .map(
          (p) => `
            <div class="fd-period">
              <div class="fd-label">${p.label}</div>
              ${getWeatherSvg(p.icon, { isDay: p.isDay, size: 52, color: '#111111', bg: '#FFFFFF' })}
              <div class="fd-ptemp">${p.temp}°</div>
              <div class="fd-prain">${getDropletSvg(15, '#333333')} ${p.rainProb}%</div>
            </div>`
        )
        .join('');
      const metric = (label, value) =>
        `<div class="fd-metric"><span class="fd-label">${label}</span><span class="fd-val">${value}</span></div>`;
      return `
        <div class="bento-card fd-row">
          <div class="fd-main">
            <div class="fd-day">${escapeHtml(weekday)} <span class="fd-date">${date}/${month}</span></div>
            <div class="fd-temps">
              ${getWeatherSvg(day.icon, { isDay: 1, size: 72, color: '#111111', bg })}
              <span class="fd-max">${day.max}°</span>
              <span class="fd-min">${day.min}°</span>
            </div>
            <div class="fd-desc">${escapeHtml(day.description)}</div>
          </div>
          <div class="fd-periods">${periodsHtml}</div>
          <div class="fd-metrics">
            ${metric('Chuva', `${day.rainProb}% · ${day.rainMm} mm`)}
            ${metric('Vento', `${day.wind} km/h`)}
            ${metric('Rajada', `${day.gust} km/h`)}
            ${metric('UV', day.uv)}
            ${metric('Umidade', `${day.humidity}%`)}
          </div>
        </div>
      `;
    })
    .join('');

  const extraCss = `
    .fd-header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      padding: 0 6px;
    }

    .fd-title {
      font-size: 26px;
      font-weight: 700;
      letter-spacing: -0.3px;
    }

    .fd-city {
      font-size: 18px;
      font-weight: 600;
      color: #444444;
    }

    .fd-list {
      flex: 1;
      display: grid;
      grid-template-rows: repeat(6, 1fr);
      gap: 10px;
      min-height: 0;
    }

    .fd-row {
      display: grid;
      grid-template-columns: 290px 1fr 290px;
      gap: 18px;
      align-items: center;
      padding: 10px 20px;
      min-height: 0;
    }

    .fd-day {
      font-size: 27px;
      font-weight: 700;
      line-height: 1.1;
    }

    .fd-date {
      font-size: 20px;
      font-weight: 600;
      color: #444444;
    }

    .fd-temps {
      display: flex;
      align-items: center;
      gap: 12px;
      margin: 2px 0;
    }

    .fd-max {
      font-size: 56px;
      font-weight: 800;
      letter-spacing: -2px;
      line-height: 1;
    }

    .fd-min {
      font-size: 34px;
      font-weight: 600;
      color: #444444;
      line-height: 1;
    }

    .fd-desc {
      font-size: 19px;
      font-weight: 600;
      color: #333333;
      white-space: nowrap;
    }

    .fd-periods {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
      height: 100%;
    }

    .fd-period {
      background: #FFFFFF;
      border-radius: 16px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }

    .fd-label {
      font-size: 17px;
      font-weight: 600;
      color: #444444;
    }

    .fd-ptemp {
      font-size: 27px;
      font-weight: 700;
      line-height: 1.1;
    }

    .fd-prain {
      font-size: 18px;
      font-weight: 600;
      color: #333333;
    }

    .fd-metrics {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .fd-metric {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      white-space: nowrap;
    }

    .fd-val {
      font-size: 20px;
      font-weight: 700;
    }
  `;

  const bodyHtml = `
    <div class="canvas">
      ${renderTabBar('weather')}

      <div class="fd-header">
        <span class="fd-title">Próximos 6 dias</span>
        <span class="fd-city">${escapeHtml(LOCATION_NAME)}</span>
      </div>

      <section class="fd-list">${daysHtml}</section>

      ${renderWeatherViewToggle('overview')}
      ${renderFooterBar(nowParts.timeStr)}
    </div>
  `;

  return wrapDocument(extraCss, bodyHtml);
}

// ---------- Tela 2B: Clima do Dia em Tela Inteira (weather_day.png) ----------

function buildWeatherDayHtml({ now, weather }) {
  const nowParts = getDateParts(now);

  const extraCss = `
    .day-hero {
      flex: 1;
      padding: 34px 36px 30px 36px;
      justify-content: space-between;
      gap: 24px;
    }

    .day-hero .hero-date {
      font-size: 40px;
      font-weight: 700;
      letter-spacing: -0.8px;
    }

    .day-hero .hero-location {
      margin-top: 8px;
      font-size: 20px;
      letter-spacing: 0.16em;
    }

    .day-center {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 28px;
      padding: 10px 0;
    }

    .day-temp-col {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .day-temp {
      font-size: 210px;
      font-weight: 800;
      line-height: 0.84;
      letter-spacing: -10px;
      color: #FFFFFF;
    }

    .day-desc {
      font-size: 44px;
      font-weight: 700;
      color: #FFFFFF;
      line-height: 1.1;
    }

    .day-feels {
      font-size: 26px;
      font-weight: 400;
      color: #CCCCCC;
    }

    .day-icon-wrap {
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      padding-right: 12px;
    }

    .day-metrics-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 16px;
      width: 100%;
    }

    .day-metrics-grid .hero-metric {
      padding: 20px 22px;
      border-radius: 22px;
      gap: 8px;
    }

    .day-metrics-grid .hm-label {
      font-size: 16px;
    }

    .day-metrics-grid .hm-val {
      font-size: 34px;
    }

    .day-chart-card {
      padding: 20px 26px 14px 26px;
    }

    .day-chart-card .card-kicker {
      font-size: 18px;
    }
  `;

  const bodyHtml = `
    <div class="canvas">
      ${renderTabBar('weather')}

      <section class="hero day-hero">
        <div class="hero-top">
          <div>
            <div class="hero-date">${escapeHtml(formatHeaderDate(now))}</div>
            <div class="hero-location">${escapeHtml(LOCATION_NAME)}</div>
          </div>
        </div>

        <div class="day-center">
          <div class="day-temp-col">
            <div class="day-temp">${weather.temp}°</div>
            <div class="day-desc">${escapeHtml(weather.description)}</div>
            <div class="day-feels">Sensação térmica ${weather.feelsLike}°</div>
          </div>
          <div class="day-icon-wrap">
            ${getWeatherSvg(weather.icon, { isDay: weather.isDay, size: 210, color: '#FFFFFF', bg: '#111111' })}
          </div>
        </div>

        <div class="day-metrics-grid">
          <div class="hero-metric">
            <span class="hm-label">Máx / Mín</span>
            <span class="hm-val">${weather.max}° / ${weather.min}°</span>
          </div>
          <div class="hero-metric">
            <span class="hm-label">Umidade</span>
            <span class="hm-val">${weather.humidity}%</span>
          </div>
          <div class="hero-metric">
            <span class="hm-label">Chuva hoje</span>
            <span class="hm-val">${weather.rainProb}%</span>
          </div>
          <div class="hero-metric">
            <span class="hm-label">Vento</span>
            <span class="hm-val">${weather.windSpeed} km/h</span>
          </div>
          <div class="hero-metric">
            <span class="hm-label">Índice UV</span>
            <span class="hm-val">Máx ${weather.uvMax}</span>
          </div>
          <div class="hero-metric">
            <span class="hm-label">Sol</span>
            <span class="hm-val">${escapeHtml(weather.sunrise)}·${escapeHtml(weather.sunset)}</span>
          </div>
        </div>
      </section>

      <section class="bento-card day-chart-card">
        <div class="card-header">
          <span class="card-kicker">Hoje · Próximas 12 horas</span>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-line"></span>Temperatura</span>
            <span class="legend-item"><span class="legend-bar"></span>Prob. chuva</span>
          </div>
        </div>
        ${buildHourlyChartSvg(weather.hourly, 276)}
      </section>

      ${renderWeatherViewToggle('day')}
      ${renderFooterBar(nowParts.timeStr)}
    </div>
  `;

  return wrapDocument(extraCss, bodyHtml);
}

async function renderToGrayscalePng(page, html, outPath) {
  await page.setContent(html, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready).catch(() => {});

  const screenshotBuffer = await page.screenshot({
    type: 'png',
    fullPage: false,
  });

  await sharp(screenshotBuffer)
    .resize(WIDTH, HEIGHT, { fit: 'cover' })
    .removeAlpha()
    .toColourspace('b-w')
    .png({ compressionLevel: 9, palette: false })
    .toFile(`${outPath}.tmp`);

  const meta = await sharp(`${outPath}.tmp`).metadata();
  if (
    meta.width !== WIDTH ||
    meta.height !== HEIGHT ||
    meta.hasAlpha ||
    meta.channels !== 1
  ) {
    throw new Error(`Formato inválido para eips em ${outPath}: ${JSON.stringify(meta)}`);
  }

  await fs.rename(`${outPath}.tmp`, outPath);
  console.log(
    `[dashboard] Salvo ${path.basename(outPath)} (${meta.width}x${meta.height}, space=${meta.space}, channels=${meta.channels}, hasAlpha=${meta.hasAlpha})`
  );
}

async function main() {
  const now = new Date();
  console.log(`[dashboard] Gerando as telas de agenda e clima E-Ink em ${TIMEZONE} (${now.toISOString()})...`);

  const [weather, calendar] = await Promise.all([
    fetchWeather(now),
    fetchCalendarEvents(now),
  ]);

  console.log(
    `[dashboard] Clima (${LOCATION_NAME}): ${weather.temp}°C, ${weather.description}, Máx ${weather.max}°/Mín ${weather.min}°, Vento ${weather.windSpeed}km/h, UV ${weather.uvMax}`
  );
  console.log(
    `[dashboard] Agenda: ${calendar.configured ? `${calendar.events.length} evento(s) nos próximos ${AGENDA_DAYS} dias` : 'GCAL_ICS_URL não definida'}`
  );

  await fs.mkdir(PUBLIC_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: 1,
    });

    await renderToGrayscalePng(
      page,
      buildAgendaHtml({ now, weather, calendar }),
      path.join(PUBLIC_DIR, 'dashboard.png')
    );

    await renderToGrayscalePng(
      page,
      buildWeatherOnlyHtml({ now, weather }),
      path.join(PUBLIC_DIR, 'weather.png')
    );

    await renderToGrayscalePng(
      page,
      buildWeatherDayHtml({ now, weather }),
      path.join(PUBLIC_DIR, 'weather_day.png')
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[dashboard] Erro fatal:', err);
  process.exit(1);
});
