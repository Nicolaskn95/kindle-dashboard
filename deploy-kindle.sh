#!/bin/bash
# Gera a tela e envia tudo para o Kindle via SSH (KOReader): dash.sh, foto, recortes, ha.conf,
# menu do KUAL e atalho da biblioteca.
# Uso: bash ~/kindle-dashboard/deploy-kindle.sh [IP_DO_KINDLE] [PORTA]

set -euo pipefail
IP="${1:-192.168.15.19}"
PORT="${2:-2222}"
DIR="$(cd "$(dirname "$0")" && pwd)"
AC_ID="quarto_samsung_airconditioner_tp1x_da_ac_rac_01001_0000"

echo "1/3 Gerando as telas..."
sh -n "$DIR/kindle/dash.sh"
(cd "$DIR" && node generate.mjs && node generate-ar.mjs)

echo "2/3 Conferindo o acesso ao Home Assistant..."
. "$DIR/homeassistant/.env"
printf 'Authorization: Bearer %s\n' "$HA_TOKEN" |
  curl -fsS -o /dev/null --max-time 10 -H @- "$HA_URL/api/states/climate.$AC_ID" || {
  echo "ERRO: confira o token em homeassistant/.env e se o container está rodando."
  exit 1
}

TMP="$(mktemp -d)" # só o seu usuário lê; contém o token
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/dashboard" "$TMP/extensions" "$TMP/documents"
cp "$DIR"/kindle/{dash,go,test-rtc}.sh "$DIR/public/photo.png" "$TMP/dashboard/"
cp -r "$DIR/public/ar" "$TMP/dashboard/"
cp "$DIR"/public/{dashboard,weather,weather_day}.png "$TMP/dashboard/"
cp -r "$DIR/kindle/kual-extension/dashboard" "$TMP/extensions/"
cp "$DIR/kindle/library/ar-do-quarto.sh" "$TMP/documents/"
printf 'HA_URL="%s"\nHA_TOKEN="%s"\nAC_ID="%s"\n' "$HA_URL" "$HA_TOKEN" "$AC_ID" > "$TMP/dashboard/ha.conf"

echo "3/3 Enviando para $IP:$PORT e iniciando (se pedir senha, apenas aperte Enter)..."
tar -C "$TMP" -cf - dashboard extensions documents | ssh -p "$PORT" -o PubkeyAuthentication=no -o ConnectTimeout=8 "root@${IP}" \
  "cd /mnt/us && tar -xof - && cd dashboard && sync && sh go.sh"

echo "Pronto! Em ~15s a tela aparece no Kindle."
