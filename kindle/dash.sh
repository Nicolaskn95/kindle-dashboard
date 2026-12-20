#!/bin/sh
# ==============================================================================
# Dashboard E-Ink para Kindle Paperwhite 4 (10ª geração)
# Recursos:
#   - 3 abas interativas no topo (troca instantânea offline):
#       [ Agenda ] (X < 357) | [ Clima Tempo ] (357..715) | [ Foto ] (X > 715)
#   - Na aba Clima Tempo, chave acima do rodapé (Y 1260..1364):
#       [ Visão Geral ] (X < 536) | [ Hoje · Tela Inteira ] (X >= 536)
#   - Controles de brilho e cor no rodapé (Y >= 1365):
#       [ - LUZ ] (-4) | [ COR ] (inverte cor) | [ Centro ] (liga/apaga) | [ LUZ + ] (+4)
#   - Auto-atualização OTA via GitHub Pages (baixa e aplica novo dash.sh sozinho)
# ==============================================================================

# --- Configurações (edite no GitHub e dê git push: o Kindle atualiza sozinho!) ---
PAGES_BASE_URL="https://nicolaskn95.github.io/kindle-dashboard"
# A aba "Foto" (/mnt/us/dashboard/photo.png) é 100% local e NUNCA é baixada da internet.

# 1 = baixa e aplica dash.sh automaticamente do GitHub Pages (OTA)
# 0 = desativa OTA
AUTO_UPDATE=1

# 1 = mantém touch ativo (abas no topo + brilho no rodapé) e luz frontal ligada
# 0 = modo economia máxima com suspensão profunda rtcwake (sem touch/luz)
TOUCH_BRIGHTNESS=1

# Brilho inicial (0 a 24) caso ainda não exista valor salvo
DEFAULT_BRIGHTNESS=8

# Passo de aumento/redução ao tocar nos botões [ - ] e [ + ] do rodapé
BRIGHTNESS_STEP=4

# Zonas de toque (tela 1072x1448)
TOUCH_TOP_MAX_Y=120
TOUCH_TAB1_MAX_X=357
TOUCH_TAB2_MAX_X=715

TOUCH_WEATHER_SWITCH_MIN_Y=1260
TOUCH_WEATHER_SWITCH_MAX_Y=1364
TOUCH_WEATHER_MID_X=536

TOUCH_BAR_MIN_Y=1365
TOUCH_LEFT_MAX_X=250
TOUCH_INVERT_MAX_X=415
TOUCH_RIGHT_MIN_X=820

# Binário FBInk (copiado para /var/tmp porque /mnt/us pode estar montado noexec)
FBINK_SRC="/mnt/us/libkh/bin/fbink"
FBINK_BIN="/var/tmp/dash-fbink"
BTN_INVERT_X=254
BTN_INVERT_Y=1372

# Dispositivo RTC usado quando TOUCH_BRIGHTNESS=0
RTC_DEV="/dev/rtc1"

# Intervalo entre atualizações em segundos (1800 = 30 minutos)
SLEEP_SECONDS=1800

# Tempo máximo (segundos) aguardando o Wi-Fi conectar
WIFI_TIMEOUT=45

# Diretório de trabalho no Kindle
WORK_DIR="/mnt/us/dashboard"
SELF_SCRIPT="$WORK_DIR/dash.sh"
TMP_SCRIPT="$WORK_DIR/dash.tmp.sh"
IMG_AGENDA="$WORK_DIR/dashboard.png"
IMG_WEATHER="$WORK_DIR/weather.png"
IMG_WEATHER_DAY="$WORK_DIR/weather_day.png"
IMG_PHOTO="$WORK_DIR/photo.png"
BTN_INVERT="$WORK_DIR/btn_invert.png"
TMP_IMG="$WORK_DIR/download.tmp.png"
LOG_FILE="$WORK_DIR/dash.log"
BRIGHT_FILE="$WORK_DIR/brightness"
LAST_ON_FILE="$WORK_DIR/brightness_last_on"
MODE_FILE="$WORK_DIR/mode"
WEATHER_VIEW_FILE="$WORK_DIR/weather_view"
PID_FILE="$WORK_DIR/dash.pid"
TOUCH_PID_FILE="$WORK_DIR/touch.pid"

# Se o firmware antigo do Kindle falhar por certificado CA expirado, altere para 1
CURL_INSECURE=0

TOUCH_PID=""

mkdir -p "$WORK_DIR"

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

get_mode() {
  if [ -r "$MODE_FILE" ]; then
    M="$(cat "$MODE_FILE" 2>/dev/null | tr -dc 'a-z')"
    case "$M" in
      agenda|weather|photo) echo "$M"; return ;;
    esac
  fi
  echo "agenda"
}

get_weather_view() {
  if [ -r "$WEATHER_VIEW_FILE" ]; then
    V="$(cat "$WEATHER_VIEW_FILE" 2>/dev/null | tr -dc 'a-z')"
    case "$V" in
      overview|day) echo "$V"; return ;;
    esac
  fi
  echo "overview"
}

get_mode_image() {
  case "$1" in
    weather)
      if [ "$(get_weather_view)" = "day" ] && [ -f "$IMG_WEATHER_DAY" ]; then
        echo "$IMG_WEATHER_DAY"
      else
        echo "$IMG_WEATHER"
      fi
      ;;
    photo)   echo "$IMG_PHOTO" ;;
    *)       echo "$IMG_AGENDA" ;;
  esac
}

setup_fbink() {
  if [ -f "$FBINK_SRC" ]; then
    cp -f "$FBINK_SRC" "$FBINK_BIN" 2>/dev/null || true
    chmod 755 "$FBINK_BIN" 2>/dev/null || true
  fi
  if [ ! -x "$FBINK_BIN" ] && command -v fbink >/dev/null 2>&1; then
    FBINK_BIN="$(command -v fbink)"
  fi
  if [ -x "$FBINK_BIN" ]; then
    log "Renderizador FBInk pronto em $FBINK_BIN."
  else
    log "AVISO: FBInk indisponível; usando eips (inversão por botão limitada)."
  fi
}

get_invert_file() {
  echo "$WORK_DIR/invert_$1"
}

get_invert() {
  M="$1"
  F="$(get_invert_file "$M")"
  if [ -r "$F" ]; then
    VAL="$(cat "$F" 2>/dev/null | tr -dc '0-1')"
    if [ "$VAL" = "1" ] || [ "$VAL" = "0" ]; then
      echo "$VAL"
      return
    fi
  fi
  echo "0"
}

toggle_invert() {
  CUR_MODE="$(get_mode)"
  CUR_INV="$(get_invert "$CUR_MODE")"
  if [ "$CUR_INV" = "1" ]; then
    NEXT_INV="0"
  else
    NEXT_INV="1"
  fi
  printf '%s\n' "$NEXT_INV" > "$(get_invert_file "$CUR_MODE")" 2>/dev/null || true
  log "Botão [COR] (aba $CUR_MODE): inversão $CUR_INV -> $NEXT_INV."
  render_screen
}

switch_weather_view() {
  NEW_VIEW="$1"
  CUR_VIEW="$(get_weather_view)"

  if [ "$NEW_VIEW" = "day" ] && [ ! -f "$IMG_WEATHER_DAY" ]; then
    log "AVISO: Imagem weather_day.png ainda não foi baixada."
    return
  fi

  if [ "$NEW_VIEW" = "$CUR_VIEW" ]; then
    return
  fi

  printf '%s\n' "$NEW_VIEW" > "$WEATHER_VIEW_FILE" 2>/dev/null || true
  log "Clima Tempo alterado: [$CUR_VIEW] -> [$NEW_VIEW]"
  render_screen
}

render_screen() {
  MODE="$(get_mode)"
  TARGET="$(get_mode_image "$MODE")"
  if [ ! -f "$TARGET" ]; then
    TARGET="$IMG_AGENDA"
  fi
  if [ ! -f "$TARGET" ]; then
    log "AVISO: Nenhuma imagem local disponível para exibir."
    return
  fi

  INV="$(get_invert "$MODE")"
  if [ -x "$FBINK_BIN" ]; then
    if [ "$INV" = "1" ]; then
      log "Renderizando tela [$MODE] ($TARGET) [fbink invertido]..."
      if "$FBINK_BIN" -q -b -c -h -g "file=$TARGET"; then
        if [ "$MODE" = "photo" ] && [ -f "$BTN_INVERT" ]; then
          "$FBINK_BIN" -q -b -h -g "file=$BTN_INVERT,x=$BTN_INVERT_X,y=$BTN_INVERT_Y" 2>/dev/null || true
        fi
        "$FBINK_BIN" -q -fs
        return
      fi
    else
      log "Renderizando tela [$MODE] ($TARGET) [fbink normal]..."
      if "$FBINK_BIN" -q -b -c -g "file=$TARGET"; then
        if [ "$MODE" = "photo" ] && [ -f "$BTN_INVERT" ]; then
          "$FBINK_BIN" -q -b -g "file=$BTN_INVERT,x=$BTN_INVERT_X,y=$BTN_INVERT_Y" 2>/dev/null || true
        fi
        "$FBINK_BIN" -q -fs
        return
      fi
    fi
    log "AVISO: FBInk falhou ao renderizar $TARGET; usando fallback eips."
  fi

  log "Renderizando tela [$MODE] ($TARGET) [eips]..."
  eips -c
  eips -c
  eips -f -g "$TARGET"
}

switch_mode() {
  NEW_MODE="$1"
  CUR_MODE="$(get_mode)"
  TARGET="$(get_mode_image "$NEW_MODE")"

  if [ ! -f "$TARGET" ]; then
    log "AVISO: Imagem da aba [$NEW_MODE] ainda não foi baixada."
    return
  fi

  if [ "$NEW_MODE" = "$CUR_MODE" ]; then
    return
  fi

  printf '%s\n' "$NEW_MODE" > "$MODE_FILE" 2>/dev/null || true
  log "Aba alterada: [$CUR_MODE] -> [$NEW_MODE]"
  render_screen
}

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

handle_top_tab() {
  TX="$1"
  TY="$2"
  if [ "$TX" -lt "$TOUCH_TAB1_MAX_X" ]; then
    log "Toque aba [Agenda] (X=$TX, Y=$TY)"
    switch_mode "agenda"
  elif [ "$TX" -le "$TOUCH_TAB2_MAX_X" ]; then
    log "Toque aba [Clima Tempo] (X=$TX, Y=$TY)"
    switch_mode "weather"
  else
    log "Toque aba [Foto] (X=$TX, Y=$TY)"
    switch_mode "photo"
  fi
}

handle_weather_switch() {
  TX="$1"
  TY="$2"
  if [ "$(get_mode)" != "weather" ]; then
    return
  fi
  if [ "$TX" -lt "$TOUCH_WEATHER_MID_X" ]; then
    log "Toque Clima [Visão Geral] (X=$TX, Y=$TY)"
    switch_weather_view "overview"
  else
    log "Toque Clima [Hoje · Tela Inteira] (X=$TX, Y=$TY)"
    switch_weather_view "day"
  fi
}

handle_bottom_light() {
  TX="$1"
  TY="$2"
  CUR="$(get_saved_brightness)"

  if [ "$TX" -lt "$TOUCH_LEFT_MAX_X" ]; then
    NEXT=$((CUR - BRIGHTNESS_STEP))
    [ "$NEXT" -lt 0 ] && NEXT=0
    apply_brightness "$NEXT"
    log "Botão [-] (X=$TX, Y=$TY): brilho $CUR -> $NEXT/24."
  elif [ "$TX" -lt "$TOUCH_INVERT_MAX_X" ]; then
    log "Toque botão [COR] (X=$TX, Y=$TY)"
    toggle_invert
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
    log "AVISO: Dispositivo touchscreen não encontrado; controles por toque desativados."
    return 1
  fi

  log "Touch ativo em $TOUCH_DEV (Topo Y<=$TOUCH_TOP_MAX_Y: Abas | Rodapé Y>=$TOUCH_BAR_MIN_Y: Brilho)."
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
            if [ "$LAST_Y" -le "$TOUCH_TOP_MAX_Y" ]; then
              LAST_ACT="$NOW"
              handle_top_tab "$LAST_X" "$LAST_Y"
            elif [ "$LAST_Y" -ge "$TOUCH_WEATHER_SWITCH_MIN_Y" ] && [ "$LAST_Y" -le "$TOUCH_WEATHER_SWITCH_MAX_Y" ]; then
              if [ "$(get_mode)" = "weather" ]; then
                LAST_ACT="$NOW"
                handle_weather_switch "$LAST_X" "$LAST_Y"
              fi
            elif [ "$LAST_Y" -ge "$TOUCH_BAR_MIN_Y" ]; then
              LAST_ACT="$NOW"
              handle_bottom_light "$LAST_X" "$LAST_Y"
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

fetch_repo_file() {
  FILENAME="$1"
  OUT="$2"
  TS="$(date +%s 2>/dev/null || echo 1)"
  URL="${PAGES_BASE_URL}/${FILENAME}?t=${TS}"

  if [ "$CURL_INSECURE" = "1" ]; then
    curl -k -fsSL -H "Cache-Control: no-cache" --connect-timeout 15 --max-time 45 -o "$OUT" "$URL"
  else
    curl -fsSL -H "Cache-Control: no-cache" --connect-timeout 15 --max-time 45 -o "$OUT" "$URL"
  fi
}

self_update() {
  [ "$AUTO_UPDATE" = "1" ] || return 0
  rm -f "$TMP_SCRIPT"

  if ! fetch_repo_file "dash.sh" "$TMP_SCRIPT"; then
    rm -f "$TMP_SCRIPT"
    return 0
  fi

  if ! head -n 1 "$TMP_SCRIPT" 2>/dev/null | grep -q '^#!/bin/sh'; then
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

download_one_png() {
  FILENAME="$1"
  DEST="$2"

  rm -f "$TMP_IMG"
  if ! fetch_repo_file "$FILENAME" "$TMP_IMG"; then
    log "AVISO: Falha ao baixar $FILENAME."
    rm -f "$TMP_IMG"
    return 1
  fi

  if ! is_valid_png "$TMP_IMG"; then
    log "AVISO: $FILENAME baixado não é um PNG válido."
    rm -f "$TMP_IMG"
    return 1
  fi

  if [ -f "$DEST" ] && cmp -s "$TMP_IMG" "$DEST"; then
    rm -f "$TMP_IMG"
    return 2
  fi

  mv -f "$TMP_IMG" "$DEST"
  return 0
}

download_all_screens() {
  OK=0
  CHANGED=0

  download_one_png "dashboard.png" "$IMG_AGENDA"
  RC1=$?
  if [ "$RC1" -eq 0 ]; then
    OK=1
    CHANGED=1
  elif [ "$RC1" -eq 2 ]; then
    OK=1
  fi

  download_one_png "weather.png" "$IMG_WEATHER"
  RC2=$?
  if [ "$RC2" -eq 0 ]; then
    CHANGED=1
  fi

  download_one_png "weather_day.png" "$IMG_WEATHER_DAY"
  RC3=$?
  if [ "$RC3" -eq 0 ]; then
    CHANGED=1
  fi
  # photo.png é mantido 100% local no Kindle (nunca sobrescrito pela nuvem)

  if [ "$OK" = "1" ]; then
    if [ "$CHANGED" = "1" ]; then
      log "Telas Agenda e Clima (Geral + Dia) atualizadas (photo.png mantido local)."
      return 0
    fi
    log "Telas Agenda e Clima sem alteração no servidor (photo.png mantido local)."
    return 2
  fi
  return 1
}

wait_next_cycle() {
  sync
  if [ "$TOUCH_BRIGHTNESS" = "1" ]; then
    apply_brightness "$(get_saved_brightness)"
    log "Aguardando ${SLEEP_SECONDS}s (abas + brilho por toque ativos)..."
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
log "=== Iniciando Kindle E-Ink Dashboard (3 Abas + Clima Dia + Brilho + Cor + OTA) ==="
disable_ui_and_light
setup_fbink
start_touch_listener
render_screen

while true; do
  trim_log

  if wifi_on_and_wait; then
    self_update
    if download_all_screens; then
      render_screen
    fi
  fi

  wifi_off
  wait_next_cycle
done
