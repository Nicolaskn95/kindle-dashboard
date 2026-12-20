#!/bin/bash
# Inicia o Dashboard E-Ink no Kindle via SSH (KOReader) com 1 comando no PC.
# Uso: ./start-kindle.sh [IP_DO_KINDLE] [PORTA]

IP="${1:-192.168.15.19}"
PORT="${2:-2222}"

echo "Conectando no Kindle ($IP:$PORT)... (se pedir senha, apenas aperte Enter)"
ssh -p "$PORT" \
  -o PubkeyAuthentication=no \
  -o ConnectTimeout=8 \
  "root@${IP}" \
  "nohup sh -c 'sleep 2; killall -9 koreader.sh luajit reader.lua 2>/dev/null; sleep 1; sh /mnt/us/dashboard/dash.sh' </dev/null >/dev/null 2>&1 &"

if [ $? -eq 0 ]; then
  echo "Dashboard iniciado! Em ~15 segundos a tela do Kindle vai atualizar."
else
  echo "Não foi possível conectar. Confira se o SSH do KOReader está ligado e se o IP é $IP."
fi
