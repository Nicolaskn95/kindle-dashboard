# Kindle Paperwhite 4: controle do ar-condicionado

Tela única para um **Kindle Paperwhite 4** com jailbreak: sua foto ao fundo, com os dados e botões
de um **Samsung WindFree**. Tudo na rede local, via Home Assistant + [LocalThings](https://github.com/mbillow/localthings).

```
Kindle (dash.sh) --Wi-Fi--> Home Assistant no PC :8123 --Wi-Fi--> ar-condicionado
```

## O que a tela mostra e faz
- Temperatura do quarto, alvo, umidade, consumo, modo e estado do filtro (lidos a cada 5 min e a cada toque).
- Ligar, desligar, −/+, 23°, 24° e WindFree (toque de novo para sair; se o ar estiver desligado, ele liga).
- **Já lavei**: aparece com o filtro sujo; depois de lavar, zera o alerta (dois toques).
- Tocar no cartão do topo ou no alvo relê o estado. Rodapé: luz e inversão de cores.

## Arquivos
- `generate.mjs`: gera no PC o fundo (`public/photo.png`) e um recorte por valor (`public/ar/`).
- `kindle/dash.sh`: roda no Kindle, desenha com FBInk e fala com o Home Assistant.
- `deploy-kindle.sh`: gera e envia tudo ao Kindle via SSH.
- `homeassistant/`: `docker-compose.yml` e `test-ac.sh` (testes via linha de comando).
- `.github/workflows/update.yml`: publica só o `dash.sh` para o OTA.

## Uso
```bash
npm install && npx playwright install chromium
cd homeassistant && docker compose up -d   # token e URL em homeassistant/.env (HA_URL, HA_TOKEN)
cd .. && ./deploy-kindle.sh 192.168.15.19  # com o SSH do KOReader ligado
```
Ao mudar o `kindle/dash.sh`, aumente `DASH_VERSION`: o OTA só aplica versões maiores.
