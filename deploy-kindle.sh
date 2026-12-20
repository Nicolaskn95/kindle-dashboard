#!/bin/bash
# Instalação ÚNICA via SSH no PC: envia o dash.sh (com OTA + brilho por toque) e inicia.
# Usa `ssh ... cat >` em vez de `scp` (funciona mesmo sem `scp`/`sftp` no Kindle).
# Depois desta vez, todas as atualizações futuras do dash.sh e da imagem vão só por `git push`!
# Uso: bash ~/kindle-dashboard/deploy-kindle.sh [IP_DO_KINDLE] [PORTA]

set -e
IP="${1:-192.168.15.19}"
PORT="${2:-2222}"
DIR="$(cd "$(dirname "$0")" && pwd)"

echo "1/3 Validando sintaxe do dash.sh localmente..."
sh -n "$DIR/kindle/dash.sh"

echo "2/3 Enviando dash.sh e go.sh para $IP:$PORT (se pedir senha, apenas aperte Enter)..."
ssh -p "$PORT" -o PubkeyAuthentication=no "root@${IP}" \
  "mkdir -p /mnt/us/dashboard && cat > /mnt/us/dashboard/dash.sh" < "$DIR/kindle/dash.sh"

ssh -p "$PORT" -o PubkeyAuthentication=no "root@${IP}" \
  "cat > /mnt/us/dashboard/go.sh" < "$DIR/kindle/go.sh"

echo "3/3 Iniciando o novo dashboard no Kindle..."
ssh -p "$PORT" -o PubkeyAuthentication=no "root@${IP}" \
  "sync && sh /mnt/us/dashboard/go.sh"

echo "Pronto! Em ~15s o dashboard aparece na tela."
echo "Dica: toque na tela para ciclar o brilho (0 -> 6 -> 12 -> 18 -> 24 -> 0)."
echo "A partir de agora, qualquer 'git push' no PC atualiza tanto a imagem quanto o dash.sh sozinho!"
