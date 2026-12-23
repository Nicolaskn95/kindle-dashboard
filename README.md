# Kindle Paperwhite 4: Dashboard E-Ink

Dashboard para um **Kindle Paperwhite 4** com jailbreak, em três abas:

| Aba | Conteúdo | Origem |
|---|---|---|
| **Agenda** | Google Agenda (`.ics`) | GitHub Actions + Pages, a cada 30 min |
| **Clima Tempo** | Open-Meteo (mediana de 6 modelos): próximos 6 dias e hoje | GitHub Actions + Pages, a cada 30 min |
| **Ar-condicionado** | Sua foto com dados e botões do Samsung WindFree | Rede local, via Home Assistant + [LocalThings](https://github.com/mbillow/localthings) |

> As imagens de Agenda e Clima ficam em um endereço **público** do GitHub Pages.
> A foto e o token do Home Assistant ficam só no PC e no Kindle.

No rodapé de todas as abas: luz, inversão de cores e **Sair**, que volta à biblioteca do Kindle.

## Aba do ar
- Temperatura do quarto, alvo, umidade, consumo, modo e filtro (lidos a cada 5 min e a cada toque).
- Ligar, desligar, −/+, 23°, 24° e WindFree (toque de novo para sair; se o ar estiver desligado, ele liga).
- **Já lavei**: aparece com o filtro sujo; depois de lavar, zera o alerta (dois toques).
- Precisa do PC ligado com o Home Assistant. As outras abas não.

## Arquivos
- `generate.mjs`: Agenda e Clima (roda no GitHub Actions; secrets `GCAL_ICS_URL`, `LAT` e `LON`).
- `generate-ar.mjs`: fundo da aba do ar (`public/photo.png`) e um recorte por valor (`public/ar/`), só no PC.
- `kindle/dash.sh`: roda no Kindle. Ao mudá-lo, aumente `DASH_VERSION`: o OTA só aplica versões maiores.
- `kindle/kual-extension/`: menu do KUAL (abre a tela ou só envia um comando ao ar).
- `kindle/go.sh`: abre o dashboard; copiado para `documents/`, vira um atalho na biblioteca (requer o Universal Hotfix).
- `deploy-kindle.sh`: gera e envia tudo ao Kindle via SSH.
- `homeassistant/`: `docker-compose.yml` e `test-ac.sh`.

## Uso
```bash
cp .env.example .env   # GCAL_ICS_URL e localização
npm install && npx playwright install chromium
cd homeassistant && docker compose up -d   # token e URL em homeassistant/.env (HA_URL, HA_TOKEN)
cd .. && ./deploy-kindle.sh 192.168.15.19  # com o SSH do KOReader ligado
```
