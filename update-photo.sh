#!/bin/bash
# Regera o fundo da tela (public/photo.png) localmente no PC (SEM subir para o GitHub)
# e copia direto para o Kindle via USB (se montado) ou via SSH no Wi-Fi.
# Uso: bash ~/kindle-dashboard/update-photo.sh [IP_DO_KINDLE] [PORTA]

set -e
IP="${1:-192.168.15.19}"
PORT="${2:-2222}"
DIR="$(cd "$(dirname "$0")" && pwd)"

echo "1/2 Gerando photo.png localmente (sua foto nunca sai do PC/Kindle)..."
node "$DIR/generate-ar.mjs"

if [ ! -f "$DIR/public/photo.png" ]; then
  echo "ERRO: Salve sua foto em $DIR/assets/wallpaper.jpg (ou .png/.webp) primeiro."
  exit 1
fi

if [ -d /media/developer/Kindle/dashboard ]; then
  echo "2/2 Kindle detectado no USB! Copiando photo.png para /media/developer/Kindle/dashboard/..."
  cp "$DIR/public/photo.png" /media/developer/Kindle/dashboard/photo.png
  sync
  echo "Pronto! Pode ejetar o Kindle com segurança."
else
  echo "2/2 Enviando photo.png via SSH para $IP:$PORT (se pedir senha, aperte Enter)..."
  ssh -p "$PORT" -o PubkeyAuthentication=no "root@${IP}" \
    "cat > /mnt/us/dashboard/photo.png && sync" < "$DIR/public/photo.png"
  echo "Pronto! Toque no cartão do topo no Kindle para ver a imagem atualizada."
fi
