#!/bin/sh
# ==============================================================================
# Teste rápido de rtcwake (/dev/rtc1 vs /dev/rtc0) por 15 segundos
# Uso no Kindle (via SSH ou terminal KUAL):
#   sh /mnt/us/dashboard/test-rtc.sh /dev/rtc1
#   sh /mnt/us/dashboard/test-rtc.sh /dev/rtc0
# ==============================================================================

RTC_DEV="${1:-/dev/rtc1}"
TEST_SECONDS=15
LOG_FILE="/mnt/us/dashboard/test-rtc.log"

mkdir -p "$(dirname "$LOG_FILE")"

log() {
  TS="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo 'no-date')"
  printf '[%s] %s\n' "$TS" "$1" | tee -a "$LOG_FILE"
}

log "=========================================="
log "Teste rtcwake iniciado"
log "Dispositivos RTC disponíveis:"
ls -l /dev/rtc* 2>&1 | tee -a "$LOG_FILE"

if [ ! -e "$RTC_DEV" ]; then
  log "ERRO: $RTC_DEV não existe neste Kindle."
  log "Tente executar: sh $0 /dev/rtc0"
  exit 1
fi

log "Testando: rtcwake -d $RTC_DEV -m mem -s $TEST_SECONDS"
log "AVISO: Se estiver via SSH por Wi-Fi, a conexão pode cair durante o suspend."
log "       Verifique o resultado na tela do Kindle e em $LOG_FILE após ~20s."
log "DICA:  Para um teste real de suspensão, desconecte o cabo USB (ou teste via Wi-Fi)."

eips -c 2>/dev/null || true
eips 2 3 "Testando rtcwake em $RTC_DEV por ${TEST_SECONDS}s..." 2>/dev/null || true

START_TS="$(date +%s)"
sync
sleep 1

rtcwake -d "$RTC_DEV" -m mem -s "$TEST_SECONDS" >> "$LOG_FILE" 2>&1
RC=$?

END_TS="$(date +%s)"
ELAPSED=$((END_TS - START_TS))

if [ "$RC" -eq 0 ]; then
  log "SUCESSO: rtcwake ($RTC_DEV) retornou 0 após ${ELAPSED}s!"
  eips 2 5 "SUCESSO: $RTC_DEV acordou apos ${ELAPSED}s!" 2>/dev/null || true
  if [ "$ELAPSED" -lt 10 ]; then
    log "ATENÇÃO: Acordou muito rápido (${ELAPSED}s). Pode ter sido interrompido pelo cabo USB ou evento do sistema."
    eips 2 7 "AVISO: Acordou rapido (${ELAPSED}s) - teste sem cabo USB." 2>/dev/null || true
  fi
else
  log "FALHA: rtcwake ($RTC_DEV) retornou erro $RC após ${ELAPSED}s."
  log "Tente testar o outro dispositivo: sh $0 /dev/rtc0"
  eips 2 5 "FALHA em $RTC_DEV (codigo $RC). Teste /dev/rtc0." 2>/dev/null || true
fi

exit "$RC"
