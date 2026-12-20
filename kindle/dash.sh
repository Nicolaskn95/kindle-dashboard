#!/bin/sh
# ==============================================================================
# Dashboard E-Ink para Kindle Paperwhite 4 (10ª geração)
# Copie este arquivo para: /mnt/us/dashboard/dash.sh
# ==============================================================================

# --- Configurações ---
# Substitua pela URL real do seu GitHub Pages:
IMAGE_URL="https://nicolaskn95.github.io/kindle-dashboard/dashboard.png"

# Dispositivo RTC (teste primeiro com test-rtc.sh: /dev/rtc1 ou /dev/rtc0)
RTC_DEV="/dev/rtc1"

# Intervalo entre atualizações em segundos (1800 = 30 minutos)
SLEEP_SECONDS=1800

# Tempo máximo (segundos) aguardando o Wi-Fi conectar
WIFI_TIMEOUT=45

# Diretório de trabalho no Kindle
WORK_DIR="/mnt/us/dashboard"
IMG_FILE="$WORK_DIR/dashboard.png"
TMP_IMG="$WORK_DIR/dashboard.tmp.png"
LOG_FILE="$WORK_DIR/dash.log"

# Se o firmware antigo do Kindle falhar por certificado CA expirado, altere para 1
CURL_INSECURE=0

mkdir -p "$WORK_DIR"

log() {
  TS="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo 'no-date')"
  printf '[%s] %s\n' "$TS" "$1" >> "$LOG_FILE"
  printf '[%s] %s\n' "$TS" "$1"
}

trim_log() {
  if [ -f "$LOG_FILE" ]; then
    LINES="$(wc -l < "$LOG_FILE" 2>/dev/null || echo 0)"
    if [ "$LINES" -gt 400 ]; then
      tail -n 200 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
    fi
  fi
}

cleanup() {
  log "Recebido sinal de parada. Encerrando dash.sh."
  exit 0
}

trap cleanup INT TERM

disable_ui_and_light() {
  log "Parando interface da Amazon e desativando screensaver/luz frontal..."
  stop lab126_gui 2>/dev/null || initctl stop lab126_gui 2>/dev/null || true
  stop framework 2>/dev/null || /etc/init.d/framework stop 2>/dev/null || true
  sleep 2

  lipc-set-prop com.lab126.powerd preventScreenSaver 1 2>/dev/null || true
  lipc-set-prop com.lab126.powerd flIntensity 0 2>/dev/null || true
}

wifi_on_and_wait() {
  log "Ligando Wi-Fi..."
  lipc-set-prop com.lab126.cmd wirelessEnable 1 2>/dev/null || true

  ELAPSED=0
  while [ "$ELAPSED" -lt "$WIFI_TIMEOUT" ]; do
    STATE="$(lipc-get-prop com.lab126.wifid cmState 2>/dev/null || true)"
    if [ "$STATE" = "CONNECTED" ]; then
      # Garante que a interface já recebeu IP
      if ifconfig wlan0 2>/dev/null | grep -q 'inet addr:'; then
        sleep 2
        log "Wi-Fi conectado (${ELAPSED}s)."
        return 0
      fi
    fi
    sleep 1
    ELAPSED=$((ELAPSED + 1))
  done

  log "ERRO: Timeout aguardando Wi-Fi (${WIFI_TIMEOUT}s, estado=${STATE})."
  return 1
}

wifi_off() {
  log "Desligando Wi-Fi..."
  lipc-set-prop com.lab126.cmd wirelessEnable 0 2>/dev/null || true
}

is_valid_png() {
  FILE="$1"
  [ -s "$FILE" ] || return 1
  MAGIC="$(dd if="$FILE" bs=1 skip=1 count=3 2>/dev/null)"
  [ "$MAGIC" = "PNG" ]
}

download_dashboard() {
  case "$IMAGE_URL" in
    *SEU-USUARIO*|*SEU-REPO*)
      log "ERRO: Edite IMAGE_URL no arquivo $WORK_DIR/dash.sh antes de executar."
      eips -c
      eips 2 4 "ERRO: Configure IMAGE_URL em /mnt/us/dashboard/dash.sh"
      return 1
      ;;
  esac

  rm -f "$TMP_IMG"
  FETCH_URL="${IMAGE_URL}?t=$(date +%s 2>/dev/null || echo 1)"
  log "Baixando $FETCH_URL ..."

  if [ "$CURL_INSECURE" = "1" ]; then
    curl -k -fsSL -H "Cache-Control: no-cache" --connect-timeout 15 --max-time 45 -o "$TMP_IMG" "$FETCH_URL"
  else
    curl -fsSL -H "Cache-Control: no-cache" --connect-timeout 15 --max-time 45 -o "$TMP_IMG" "$FETCH_URL"
  fi
  CURL_RC=$?

  if [ "$CURL_RC" -ne 0 ]; then
    log "ERRO: curl falhou com codigo $CURL_RC."
    rm -f "$TMP_IMG"
    return 1
  fi

  if ! is_valid_png "$TMP_IMG"; then
    log "ERRO: Arquivo baixado não é um PNG válido."
    rm -f "$TMP_IMG"
    return 1
  fi

  mv -f "$TMP_IMG" "$IMG_FILE"
  log "Imagem atualizada com sucesso."
  return 0
}

render_screen() {
  if [ -f "$IMG_FILE" ]; then
    log "Renderizando imagem na tela E-Ink..."
    eips -c
    eips -c
    eips -f -g "$IMG_FILE"
  else
    log "AVISO: Nenhuma imagem local disponível para exibir."
  fi
}

suspend_kindle() {
  # Garante que a luz frontal continue desligada antes de dormir
  lipc-set-prop com.lab126.powerd flIntensity 0 2>/dev/null || true
  sync
  sleep 2

  log "Suspendendo por ${SLEEP_SECONDS}s via rtcwake ($RTC_DEV)..."
  rtcwake -d "$RTC_DEV" -m mem -s "$SLEEP_SECONDS" >> "$LOG_FILE" 2>&1
  RTC_RC=$?

  if [ "$RTC_RC" -ne 0 ]; then
    log "AVISO: rtcwake falhou (codigo $RTC_RC). Usando sleep ${SLEEP_SECONDS}s como fallback."
    sleep "$SLEEP_SECONDS"
  else
    log "Kindle acordou do suspend."
  fi

  # Em alguns firmwares a luz frontal pode voltar ao acordar
  lipc-set-prop com.lab126.powerd flIntensity 0 2>/dev/null || true
}

# --- Execução principal ---
log "=== Iniciando Kindle E-Ink Dashboard ==="
disable_ui_and_light

while true; do
  trim_log

  if wifi_on_and_wait; then
    if download_dashboard; then
      render_screen
    fi
  fi

  wifi_off
  suspend_kindle
done
