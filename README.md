# Kindle Paperwhite 4 — Dashboard E-Ink (Clima + Google Agenda)

Projeto para transformar um **Kindle Paperwhite 4 (10ª geração)** com jailbreak em um dashboard E-Ink atualizado automaticamente a cada 30 minutos via **GitHub Actions + GitHub Pages**.

## Recursos
- **Clima (Open-Meteo):** temperatura atual, sensação térmica, máxima/mínima, umidade, probabilidade de chuva e previsão para os próximos 3 dias (padrão: Sorocaba, SP).
- **Google Agenda (`.ics`):** leitura de calendário privado via variável de ambiente `GCAL_ICS_URL`, com suporte a eventos recorrentes (`RRULE`), exceções (`EXDATE`), reagendamentos (`RECURRENCE-ID`) e eventos de dia inteiro.
- **Formato exato para `eips`:** PNG `1072×1448`, 8-bit em escala de cinza (`b-w`), sem canal alpha.

## Estrutura
- `generate.mjs` — busca dados, renderiza HTML/CSS de alto contraste via Playwright e converte com Sharp para `public/dashboard.png`.
- `.github/workflows/update.yml` — executa a cada 30 minutos (`*/30 * * * *`) ou manualmente e publica `public/` na branch `gh-pages`.
- `kindle/dash.sh` — script principal para rodar no Kindle (`/mnt/us/dashboard/dash.sh`).
- `kindle/test-rtc.sh` — teste seguro de 15 segundos para validar `/dev/rtc1` vs `/dev/rtc0`.

## Uso local
```bash
cp .env.example .env
# Edite .env com sua URL secreta .ics do Google Calendar
npm install
npx playwright install chromium
node generate.mjs
```
A imagem será salva em `public/dashboard.png`.
