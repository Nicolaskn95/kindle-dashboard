#!/bin/bash
# Envia dash.sh, go.sh e (se existir) public/photo.png local para o Kindle via SSH.
# Uso: bash ~/kindle-dashboard/deploy-kindle.sh [IP_DO_KINDLE] [PORTA]

set -e
IP="${1:-192.168.15.19}"
PORT="${2:-2222}"
DIR="$(cd "$(dirname "$0")" && pwd)"

echo "1/4 Validando sintaxe do dash.sh localmente..."
sh -n "$DIR/kindle/dash.sh"

echo "2/4 Enviando dash.sh e go.sh para $IP:$PORT (se pedir senha, apenas aperte Enter)..."
ssh -p "$PORT" -o PubkeyAuthentication=no "root@${IP}" \
  "mkdir -p /mnt/us/dashboard && cat > /mnt/us/dashboard/dash.sh" < "$DIR/kindle/dash.sh"

ssh -p "$PORT" -o PubkeyAuthentication=no "root@${IP}" \
  "cat > /mnt/us/dashboard/go.sh" < "$DIR/kindle/go.sh"

if [ -f "$DIR/public/photo.png" ]; then
  echo "3/4 Enviando sua foto privada (public/photo.png) direto para o Kindle..."
  ssh -p "$PORT" -o PubkeyAuthentication=no "root@${IP}" \
    "cat > /mnt/us/dashboard/photo.png" < "$DIR/public/photo.png"
else
  echo "3/4 Sem public/photo.png local (salve uma foto em assets/wallpaper.jpg e rode node generate.mjs)."
fi

echo "4/4 Iniciando o dashboard no Kindle..."
ssh -p "$PORT" -o PubkeyAuthentication=no "root@${IP}" \
  "sync && sh /mnt/us/dashboard/go.sh"

echo "Pronto! Em ~15s o dashboard aparece na tela."
