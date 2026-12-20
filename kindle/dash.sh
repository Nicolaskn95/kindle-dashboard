#!/bin/sh
# ==============================================================================
# Dashboard E-Ink para Kindle Paperwhite 4 (10ª geração)
# Recursos:
#   - Auto-atualização OTA via GitHub Pages (baixa e aplica novo dash.sh sozinho)
#   - Controle de brilho por toque na tela (0 -> 6 -> 12 -> 18 -> 24 -> 0)
#   - Modo economia extrema com rtcwake quando TOUCH_BRIGHTNESS=0
# ==============================================================================

# --- Configurações (edite no GitHub e dê git push: o Kindle atualiza sozinho!) ---
IMAGE_URL="https://nicolaskn95.github.io/kindle-dashboard/dashboard.png"
SCRIPT_URL="https://nicolaskn95.github.io/kindle-dashboard/dash.sh"

# 1 = mantém luz frontal ativa + toque na tela alterna brilho (0->6->12->18->24->0)
# 0 = modo economia máxima com suspensão profunda rtcwake (sem luz frontal)
TOUCH_BRIGHTNESS=1

# Brilho inicial (0 a 24) caso ainda não exista valor salvo
DEFAULT_BRIGHTNESS=8

# Dispositivo RTC usado quando TOUCH_BRIGHTNESS=0
RTC_DEV="/dev/rtc1"

# Intervalo entre atualizações em segundos (1800 = 30 minutos)
SLEEP_SECONDS=1800

# Tempo máximo (segundos) aguardando o Wi-Fi conectar
WIFI_TIMEOUT=45

# Passo de aumento/redução ao tocar nos botões [ - ] e [ + ] do rodapé
BRIGHTNESS_STEP=4

# Zona vertical do rodapé (tela 1072x1448): toques com Y >= 1280 acionam os botões
TOUCH_BAR_MIN_Y=1280
TOUCH_LEFT_MAX_X=430
TOUCH_RIGHT_MIN_X=640

# Diretório de trabalho no Kindle
WORK_DIR="/mnt/us/dashboard"
SELF_SCRIPT="$WORK_DIR/dash.sh"
TMP_SCRIPT="$WORK_DIR/dash.tmp.sh"
IMG_FILE="$WORK_DIR/dashboard.png"
TMP_IMG="$WORK_DIR/dashboard.tmp.png"
LOG_FILE="$WORK_DIR/dash.log"
BRIGHT_FILE="$WORK_DIR/brightness"
LAST_ON_FILE="$WORK_DIR/brightness_last_on"
PID_FILE="$WORK_DIR/dash.pid"
TOUCH_PID_FILE="$WORK_DIR/touch.pid"

# Se o firmware antigo do Kindle falhar por certificado CA expirado, altere para 1
CURL_INSECURE=0

TOUCH_PID=""

mkdir -p "$WORK_DIR"

# Evita instâncias duplicadas caso dash.sh seja iniciado novamente
kill_old_instance() {
  if [ -r "$TOUCH_PID_FILE" ]; then
    OLD_TPID="$(cat "$TOUCH_PID_FILE" 2>/dev/null | tr -dc '0-9')"
    [ -n "$OLD_TPID" ] && kill "$OLD_TPID" 2>/dev/null || true
    rm -f "$TOUCH_PID_FILE"
  fi
  if [ -r "$PID_FILE" ]; then
    OLD_PID="$(cat "$PID_FILE" 2>/dev/null | tr -dc '0-9')"
    if [ -n "$OLD_PID" ] && [ "$OLD_PID" != "$$" ]; then
      kill "$OLD_PID" 2>/dev/null || true
    fi
  fi
  printf '%s\n' "$$" > "$PID_FILE"
}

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

stop_touch_listener() {
  if [ -n "$TOUCH_PID" ]; then
    kill "$TOUCH_PID" 2>/dev/null || true
    TOUCH_PID=""
  fi
  if [ -r "$TOUCH_PID_FILE" ]; then
    OLD_TPID="$(cat "$TOUCH_PID_FILE" 2>/dev/null | tr -dc '0-9')"
    [ -n "$OLD_TPID" ] && kill "$OLD_TPID" 2>/dev/null || true
    rm -f "$TOUCH_PID_FILE"
  fi
}

cleanup() {
  stop_touch_listener
  log "Recebido sinal de parada. Encerrando dash.sh."
  exit 0
}

trap cleanup INT TERM

get_saved_brightness() {
  if [ "$TOUCH_BRIGHTNESS" != "1" ]; then
    echo 0
    return
  fi
  if [ -r "$BRIGHT_FILE" ]; then
    VAL="$(cat "$BRIGHT_FILE" 2>/dev/null | tr -dc '0-9')"
    if [ -n "$VAL" ] && [ "$VAL" -ge 0 ] && [ "$VAL" -le 24 ]; then
      echo "$VAL"
      return
    fi
  fi
  echo "$DEFAULT_BRIGHTNESS"
}

apply_brightness() {
  VAL="$1"
  [ "$VAL" -lt 0 ] && VAL=0
  [ "$VAL" -gt 24 ] && VAL=24
  printf '%s\n' "$VAL" > "$BRIGHT_FILE" 2>/dev/null || true
  if [ "$VAL" -gt 0 ]; then
    printf '%s\n' "$VAL" > "$LAST_ON_FILE" 2>/dev/null || true
  fi
  lipc-set-prop com.lab126.powerd flIntensity "$VAL" 2>/dev/null || true
}

handle_touch_button() {
  TX="$1"
  TY="$2"
  CUR="$(get_saved_brightness)"

  if [ "$TX" -lt "$TOUCH_LEFT_MAX_X" ]; then
    NEXT=$((CUR - BRIGHTNESS_STEP))
    [ "$NEXT" -lt 0 ] && NEXT=0
    apply_brightness "$NEXT"
    log "Botão [-] (X=$TX, Y=$TY): brilho $CUR -> $NEXT/24."
  elif [ "$TX" -gt "$TOUCH_RIGHT_MIN_X" ]; then
    NEXT=$((CUR + BRIGHTNESS_STEP))
    [ "$NEXT" -gt 24 ] && NEXT=24
    apply_brightness "$NEXT"
    log "Botão [+] (X=$TX, Y=$TY): brilho $CUR -> $NEXT/24."
  else
    if [ "$CUR" -gt 0 ]; then
      NEXT=0
    else
      LAST_ON="$(cat "$LAST_ON_FILE" 2>/dev/null | tr -dc '0-9')"
      if [ -n "$LAST_ON" ] && [ "$LAST_ON" -gt 0 ] && [ "$LAST_ON" -le 24 ]; then
        NEXT="$LAST_ON"
      else
        NEXT=12
      fi
    fi
    apply_brightness "$NEXT"
    log "Botão [Centro] (X=$TX, Y=$TY): brilho $CUR -> $NEXT/24."
  fi
}

read_event_words() {
  if command -v od >/dev/null 2>&1; then
    dd bs=16 count=1 <&3 2>/dev/null | od -An -t u2
  else
    dd bs=16 count=1 <&3 2>/dev/null | hexdump -v -e '8/2 "%u "'
  fi
}

find_touch_device() {
  if [ -r /proc/bus/input/devices ]; then
    EV="$(awk '
      /^$/ {
        if (has_abs && ev != "") { print "/dev/input/" ev; exit }
        has_abs = 0; ev = ""
      }
      /^B: ABS=/ { has_abs = 1 }
      /^H: Handlers=/ {
        for (i = 1; i <= NF; i++) {
          if ($i ~ /^event[0-9]+$/) ev = $i
        }
      }
      END {
        if (has_abs && ev != "") print "/dev/input/" ev
      }
    ' /proc/bus/input/devices 2>/dev/null)"
    if [ -n "$EV" ] && [ -e "$EV" ]; then
      echo "$EV"
      return 0
    fi
  fi

  for D in /sys/class/input/event*; do
    [ -r "$D/device/name" ] || continue
    NAME="$(cat "$D/device/name" 2>/dev/null | tr 'A-Z' 'a-z')"
    case "$NAME" in
      *touch*|*zforce*|*elan*|*cyttsp*|*ft5*|*goodix*|*synaptics*|*mxt*|*himax*|*pts*)
        echo "/dev/input/$(basename "$D")"
        return 0
        ;;
    esac
  done
  return 1
}

start_touch_listener() {
  [ "$TOUCH_BRIGHTNESS" = "1" ] || return 0
  stop_touch_listener

  TOUCH_DEV="$(find_touch_device)"
  if [ -z "$TOUCH_DEV" ]; then
    log "AVISO: Dispositivo touchscreen não encontrado; brilho por toque desativado."
    return 1
  fi

  log "Botões de brilho ativos em $TOUCH_DEV (rodapé Y>=$TOUCH_BAR_MIN_Y: [-] -$BRIGHTNESS_STEP | Centro liga/apaga | [+] +$BRIGHTNESS_STEP)."
  (
    exec 3< "$TOUCH_DEV" || exit 1
    LAST_X=-1
    LAST_Y=-1
    LAST_ACT=0
    while true; do
      RAW="$(read_event_words)" || { sleep 2; continue; }
      set -- $RAW
      [ $# -ge 8 ] || continue
      TYPE="$5"
      CODE="$6"
      VAL="$7"
      VAL_HI="$8"

      if [ "$TYPE" = "3" ] && [ "$VAL_HI" = "0" ]; then
        case "$CODE" in
          53|0) LAST_X="$VAL" ;;
          54|1) LAST_Y="$VAL" ;;
        esac
      elif [ "$TYPE" = "0" ] && [ "$CODE" = "0" ]; then
        if [ "$LAST_X" -ge 0 ] && [ "$LAST_Y" -ge 0 ]; then
          NOW="$(date +%s 2>/dev/null || echo 0)"
          DIFF=$((NOW - LAST_ACT))
          if [ "$DIFF" -ge 1 ] || [ "$DIFF" -lt 0 ]; then
            if [ "$LAST_Y" -ge "$TOUCH_BAR_MIN_Y" ]; then
              LAST_ACT="$NOW"
              handle_touch_button "$LAST_X" "$LAST_Y"
            fi
          fi
          LAST_X=-1
          LAST_Y=-1
        fi
      fi
    done
  ) &
  TOUCH_PID=$!
  printf '%s\n' "$TOUCH_PID" > "$TOUCH_PID_FILE"
}

disable_ui_and_light() {
  log "Parando interface da Amazon e desativando screensaver..."
  stop lab126_gui 2>/dev/null || initctl stop lab126_gui 2>/dev/null || true
  stop framework 2>/dev/null || /etc/init.d/framework stop 2>/dev/null || true
  sleep 2

  lipc-set-prop com.lab126.powerd preventScreenSaver 1 2>/dev/null || true
  apply_brightness "$(get_saved_brightness)"
}

wifi_on_and_wait() {
  log "Ligando Wi-Fi..."
  lipc-set-prop com.lab126.cmd wirelessEnable 1 2>/dev/null || true

  ELAPSED=0
  while [ "$ELAPSED" -lt "$WIFI_TIMEOUT" ]; do
    STATE="$(lipc-get-prop com.lab126.wifid cmState 2>/dev/null || true)"
    if [ "$STATE" = "CONNECTED" ]; then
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

curl_fetch() {
  URL="$1"
  OUT="$2"
  if [ "$CURL_INSECURE" = "1" ]; then
    curl -k -fsSL -H "Cache-Control: no-cache" --connect-timeout 15 --max-time 45 -o "$OUT" "$URL"
  else
    curl -fsSL -H "Cache-Control: no-cache" --connect-timeout 15 --max-time 45 -o "$OUT" "$URL"
  fi
}

self_update() {
  [ -n "$SCRIPT_URL" ] || return 0
  rm -f "$TMP_SCRIPT"
  FETCH_SCRIPT="${SCRIPT_URL}?t=$(date +%s 2>/dev/null || echo 1)"

  if ! curl_fetch "$FETCH_SCRIPT" "$TMP_SCRIPT"; then
    rm -f "$TMP_SCRIPT"
    return 0
  fi

  # Valida cabeçalho #!/bin/sh e sintaxe POSIX antes de aplicar
  if ! head -n 1 "$TMP_SCRIPT" 2>/dev/null | grep -q '^#!/bin/sh'; then
    log "AVISO OTA: Arquivo baixado não começa com #!/bin/sh; ignorando."
    rm -f "$TMP_SCRIPT"
    return 0
  fi

  if ! sh -n "$TMP_SCRIPT" 2>/dev/null; then
    log "AVISO OTA: Novo dash.sh falhou na validação sh -n; mantendo versão atual."
    rm -f "$TMP_SCRIPT"
    return 0
  fi

  if [ -f "$SELF_SCRIPT" ] && cmp -s "$TMP_SCRIPT" "$SELF_SCRIPT"; then
    rm -f "$TMP_SCRIPT"
    return 0
  fi

  log "OTA: Nova versão do dash.sh detectada! Aplicando e reiniciando..."
  stop_touch_listener
  mv -f "$TMP_SCRIPT" "$SELF_SCRIPT"
  sync
  exec /bin/sh "$SELF_SCRIPT"
}

is_valid_png() {
  FILE="$1"
  [ -s "$FILE" ] || return 1
  MAGIC="$(dd if="$FILE" bs=1 skip=1 count=3 2>/dev/null)"
  [ "$MAGIC" = "PNG" ]
}

download_dashboard() {
  rm -f "$TMP_IMG"
  FETCH_URL="${IMAGE_URL}?t=$(date +%s 2>/dev/null || echo 1)"
  log "Baixando $FETCH_URL ..."

  if ! curl_fetch "$FETCH_URL" "$TMP_IMG"; then
    log "ERRO: curl falhou ao baixar imagem."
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

wait_next_cycle() {
  sync
  if [ "$TOUCH_BRIGHTNESS" = "1" ]; then
    apply_brightness "$(get_saved_brightness)"
    log "Aguardando ${SLEEP_SECONDS}s com tela iluminada e toque ativo..."
    sleep "$SLEEP_SECONDS"
    return
  fi

  lipc-set-prop com.lab126.powerd flIntensity 0 2>/dev/null || true
  sleep 2
  log "Suspendendo por ${SLEEP_SECONDS}s via rtcwake ($RTC_DEV)..."
  rtcwake -d "$RTC_DEV" -m mem -s "$SLEEP_SECONDS" >> "$LOG_FILE" 2>&1
  RTC_RC=$?

  if [ "$RTC_RC" -ne 0 ]; then
    log "AVISO: rtcwake falhou (codigo $RTC_RC). Usando sleep ${SLEEP_SECONDS}s."
    sleep "$SLEEP_SECONDS"
  else
    log "Kindle acordou do suspend."
  fi
  lipc-set-prop com.lab126.powerd flIntensity 0 2>/dev/null || true
}

# --- Execução principal ---
kill_old_instance
log "=== Iniciando Kindle E-Ink Dashboard (OTA + Touch) ==="
disable_ui_and_light
start_touch_listener

while true; do
  trim_log

  if wifi_on_and_wait; then
    self_update
    if download_dashboard; then
      render_screen
    fi
  fi

  wifi_off
  wait_next_cycle
done
