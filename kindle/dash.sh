#!/bin/sh
# ==============================================================================
# Controle do ar-condicionado para Kindle Paperwhite 4 (10ª geração)
#   - Tela única: foto pessoal (photo.png) + dados e botões do ar
#   - Lê e comanda o ar pela API local do Home Assistant (dados em ha.conf)
#   - Os valores são recortes PNG prontos (pasta ar/) colados sobre a foto
#   - Rodapé: [ - LUZ ] | [ COR ] (inverte) | [ liga/apaga luz ] | [ LUZ + ]
#   - Atualização OTA deste script via GitHub Pages
# As posições abaixo precisam bater com SLOTS em generate.mjs.
# ==============================================================================

# Aumente a cada publicação: o OTA nunca troca este script por um mais antigo
DASH_VERSION=2
AUTO_UPDATE=1
PAGES_BASE_URL="https://nicolaskn95.github.io/kindle-dashboard"
OTA_SECONDS=1800

# Intervalo entre leituras do ar (o toque sempre lê na hora)
STATUS_SECONDS=300

# Brilho: 0 a 24
DEFAULT_BRIGHTNESS=8
BRIGHTNESS_STEP=4

WIFI_TIMEOUT=45

# Se o firmware falhar no OTA por certificado CA expirado, altere para 1
CURL_INSECURE=0

WORK_DIR="/mnt/us/dashboard"
SELF_SCRIPT="$WORK_DIR/dash.sh"
TMP_SCRIPT="$WORK_DIR/dash.tmp.sh"
CONF_FILE="$WORK_DIR/ha.conf"
IMG_BASE="$WORK_DIR/photo.png"
SPRITES="$WORK_DIR/ar"
LOG_FILE="$WORK_DIR/dash.log"
BRIGHT_FILE="$WORK_DIR/brightness"
LAST_ON_FILE="$WORK_DIR/brightness_last_on"
INVERT_FILE="$WORK_DIR/invert"
PID_FILE="$WORK_DIR/dash.pid"
TOUCH_PID_FILE="$WORK_DIR/touch.pid"

# FBInk é copiado para /var/tmp porque /mnt/us pode estar montado noexec
FBINK_SRC="/mnt/us/libkh/bin/fbink"
FBINK_BIN="/var/tmp/dash-fbink"
STATE_FILE="/var/tmp/dash-ac-state"
LOCK_DIR="/var/tmp/dash-lock"

TOUCH_PID=""
FILTER_ASKED=0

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

# Só encerra o PID gravado se ele ainda for um dash.sh (PIDs são reutilizados)
kill_dash_pid() {
  OLD="$(cat "$1" 2>/dev/null | tr -dc '0-9')"
  rm -f "$1"
  [ -n "$OLD" ] && [ "$OLD" != "$$" ] || return 0
  grep -q "dash.sh" "/proc/$OLD/cmdline" 2>/dev/null || return 0
  kill -9 "$OLD" 2>/dev/null || true
}

stop_touch_listener() {
  [ -n "$TOUCH_PID" ] && kill -9 "$TOUCH_PID" 2>/dev/null
  TOUCH_PID=""
}

cleanup() {
  stop_touch_listener
  log "Recebido sinal de parada. Encerrando dash.sh."
  exit 0
}
trap cleanup INT TERM

# O laço principal e o toque desenham na mesma tela: um de cada vez
lock() {
  I=0
  while ! mkdir "$LOCK_DIR" 2>/dev/null; do
    I=$((I + 1))
    [ "$I" -ge "${1:-60}" ] && return 1
    sleep 1
  done
}
unlock() { rmdir "$LOCK_DIR" 2>/dev/null || true; }

# --- Tela ---------------------------------------------------------------------

setup_fbink() {
  if [ -f "$FBINK_SRC" ]; then
    cp -f "$FBINK_SRC" "$FBINK_BIN" 2>/dev/null || true
    chmod 755 "$FBINK_BIN" 2>/dev/null || true
  fi
  if [ ! -x "$FBINK_BIN" ] && command -v fbink >/dev/null 2>&1; then
    FBINK_BIN="$(command -v fbink)"
  fi
  [ -x "$FBINK_BIN" ] || log "ERRO: FBInk não encontrado; os dados do ar não serão desenhados."
}

inverted() { [ "$(cat "$INVERT_FILE" 2>/dev/null)" = "1" ]; }

# sprite SLOT VALOR: cola ar/SLOT_VALOR.png (ou SLOT_na.png) sem atualizar a tela
sprite() {
  case "$1" in
    st)  POS="x=56,y=62" ;;
    amb) POS="x=796,y=28" ;;
    tgt) POS="x=204,y=1018" ;;
    t23) POS="x=606,y=1018" ;;
    t24) POS="x=825,y=1018" ;;
    on)  POS="x=46,y=1136" ;;
    off) POS="x=379,y=1136" ;;
    wf)  POS="x=712,y=1136" ;;
    hum) POS="x=46,y=1280" ;;
    pow) POS="x=379,y=1280" ;;
    fil) POS="x=712,y=1246" ;;
  esac
  FILE="$SPRITES/$1_$2.png"
  [ -f "$FILE" ] || FILE="$SPRITES/$1_na.png"
  if inverted; then
    "$FBINK_BIN" -q -b -h -g "file=$FILE,$POS" >/dev/null 2>&1
  else
    "$FBINK_BIN" -q -b -g "file=$FILE,$POS" >/dev/null 2>&1
  fi
}

show_filter() { # wash | confirm | ...
  sprite fil "$1"
  "$FBINK_BIN" -q -s >/dev/null 2>&1
}

show_status() { # mensagem rápida no cartão do topo
  sprite st "$1"
  "$FBINK_BIN" -q -s >/dev/null 2>&1
}

flag() { if [ "$1" = "$2" ]; then echo 1; else echo 0; fi; }

draw_values() {
  parse_state
  ON=1
  case "$MODE" in
    cool|dry|fan_only|auto|unavailable|offline) sprite st "$MODE" ;;
    off) sprite st off ;;
    *)   sprite st on ;;
  esac
  case "$MODE" in off|unavailable|offline) ON=0 ;; esac
  sprite amb "$AMB"
  sprite tgt "$TGT"
  sprite hum "$HUM"
  if [ "$POW" -ge 0 ] 2>/dev/null; then sprite pow $(((POW + 5) / 10)); else sprite pow na; fi
  sprite fil "$FIL"
  sprite on "$ON"
  sprite off "$(flag "$MODE" off)"
  case "$ON$PRESET" in 1nano|1nanosleep) sprite wf 1 ;; *) sprite wf 0 ;; esac
  sprite t23 "$(flag "$ON$TGT" 123)"
  sprite t24 "$(flag "$ON$TGT" 124)"
}

render_screen() { # redesenha tudo, com flash para limpar fantasmas
  if [ ! -f "$IMG_BASE" ]; then
    log "AVISO: $IMG_BASE não existe; rode deploy-kindle.sh no PC."
    return
  fi
  if [ ! -x "$FBINK_BIN" ]; then
    eips -c
    eips -f -g "$IMG_BASE"
    return
  fi
  if inverted; then
    "$FBINK_BIN" -q -b -c -h -g "file=$IMG_BASE" >/dev/null 2>&1
  else
    "$FBINK_BIN" -q -b -c -g "file=$IMG_BASE" >/dev/null 2>&1
  fi
  draw_values
  "$FBINK_BIN" -q -fs >/dev/null 2>&1
}

render_values() { # só os dados, sem flash
  draw_values
  "$FBINK_BIN" -q -s >/dev/null 2>&1
}

# --- Home Assistant -------------------------------------------------------------

ha_post() { # caminho, JSON
  curl -fsS --connect-timeout 8 --max-time 25 \
    -H "Authorization: Bearer $HA_TOKEN" -H "Content-Type: application/json" \
    -d "$2" "$HA_URL/api/$1"
}

# Grava em STATE_FILE: modo|ambiente|alvo|preset|umidade|watts|filtro  (-1 = sem valor)
fetch_state() {
  C="climate.$AC_ID"
  S="sensor.$AC_ID"
  TPL="{{ states('$C') }}"
  TPL="$TPL|{{ state_attr('$C','current_temperature')|float(-1)|round|int }}"
  TPL="$TPL|{{ state_attr('$C','temperature')|float(-1)|round|int }}"
  TPL="$TPL|{{ state_attr('$C','preset_mode') }}"
  TPL="$TPL|{{ states('${S}_umidade')|float(-1)|round|int }}"
  TPL="$TPL|{{ states('${S}_potencia')|float(-1)|round|int }}"
  TPL="$TPL|{{ states('${S}_estado_do_filtro') }}"
  if ! NEW="$(ha_post template "{\"template\":\"$TPL\"}" 2>>"$LOG_FILE")" || [ -z "$NEW" ]; then
    log "AVISO: Home Assistant não respondeu em $HA_URL."
    NEW="offline|-1|-1||-1|-1|"
  fi
  printf '%s\n' "$NEW" > "$STATE_FILE"
  case "$NEW" in offline*) return 1 ;; esac
}

parse_state() {
  MODE=offline; AMB=-1; TGT=-1; PRESET=""; HUM=-1; POW=-1; FIL=""
  [ -r "$STATE_FILE" ] && IFS='|' read -r MODE AMB TGT PRESET HUM POW FIL < "$STATE_FILE"
}

refresh_if_changed() {
  BEFORE="$(cat "$STATE_FILE" 2>/dev/null)"
  wifi_ready
  fetch_state
  [ "$(cat "$STATE_FILE")" = "$BEFORE" ] || render_values
}

climate() { # serviço [campos JSON extras]
  ha_post "services/climate/$1" "{\"entity_id\":\"climate.$AC_ID\"${2:+,$2}}" >/dev/null 2>>"$LOG_FILE"
}
set_temp() { climate set_temperature "\"temperature\":$1"; }

ac_command() {
  parse_state
  case "$1" in
    on)  climate turn_on ;;
    off) climate turn_off ;;
    23|24) set_temp "$1" ;;
    down|up)
      [ "$TGT" -ge 16 ] || return 1
      if [ "$1" = "up" ]; then T=$((TGT + 1)); else T=$((TGT - 1)); fi
      [ "$T" -ge 16 ] && [ "$T" -le 30 ] || return 0
      set_temp "$T"
      ;;
    filter)
      ha_post services/button/press "{\"entity_id\":\"button.${AC_ID}_redefinir_filtro_de_ar\"}" >/dev/null 2>>"$LOG_FILE"
      ;;
    windfree)
      case "$MODE$PRESET" in
        off*) # WindFree só existe com o ar ligado
          climate turn_on || return 1
          sleep 3
          climate set_preset_mode '"preset_mode":"nano"'
          ;;
        *nano|*nanosleep) climate set_preset_mode '"preset_mode":"none"' ;;
        *) climate set_preset_mode '"preset_mode":"nano"' ;;
      esac
      ;;
  esac
}

handle_ac() {
  log "Toque: $1"
  show_status sending
  wifi_ready
  if [ "$1" = "refresh" ]; then
    fetch_state
    render_screen
    return
  fi
  # Parte do estado real: o ar pode ter mudado pelo controle remoto
  if ! fetch_state; then
    render_values
    return
  fi
  if ac_command "$1"; then
    sleep 2
    fetch_state
    render_values
    # O ar às vezes demora a confirmar
    sleep 3
    refresh_if_changed
  else
    log "AVISO: comando $1 falhou."
    show_status error
    sleep 3
    fetch_state
    render_values
  fi
}

# Zera o contador do filtro depois de lavado. Exige dois toques em até 10s.
handle_filter() {
  parse_state
  case "$FIL" in
    wash|replace) ;;
    *) handle_ac refresh; return ;;
  esac
  NOW="$(date +%s)"
  if [ $((NOW - FILTER_ASKED)) -le 10 ]; then
    FILTER_ASKED=0
    handle_ac filter
    return
  fi
  FILTER_ASKED="$NOW"
  show_filter confirm
  (
    sleep 11
    lock 60 || exit 0
    parse_state
    show_filter "$FIL"
    unlock
  ) &
}

# --- Luz e cor --------------------------------------------------------------------

get_saved_brightness() {
  VAL="$(cat "$BRIGHT_FILE" 2>/dev/null | tr -dc '0-9')"
  if [ -n "$VAL" ] && [ "$VAL" -le 24 ]; then echo "$VAL"; else echo "$DEFAULT_BRIGHTNESS"; fi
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

toggle_light() {
  if [ "$(get_saved_brightness)" -gt 0 ]; then
    apply_brightness 0
  else
    LAST_ON="$(cat "$LAST_ON_FILE" 2>/dev/null | tr -dc '0-9')"
    apply_brightness "${LAST_ON:-12}"
  fi
}

toggle_invert() {
  if inverted; then echo 0 > "$INVERT_FILE"; else echo 1 > "$INVERT_FILE"; fi
  render_screen
}

# --- Toque ------------------------------------------------------------------------

handle_touch() { # X Y
  if [ "$2" -ge 1365 ]; then
    if [ "$1" -lt 246 ]; then
      apply_brightness $(($(get_saved_brightness) - BRIGHTNESS_STEP))
    elif [ "$1" -lt 412 ]; then
      toggle_invert
    elif [ "$1" -le 826 ]; then
      toggle_light
    else
      apply_brightness $(($(get_saved_brightness) + BRIGHTNESS_STEP))
    fi
  elif [ "$2" -ge 1240 ]; then
    if [ "$1" -ge 703 ]; then handle_filter; else handle_ac refresh; fi
  elif [ "$2" -ge 1129 ]; then
    if [ "$1" -lt 370 ]; then
      handle_ac on
    elif [ "$1" -lt 703 ]; then
      handle_ac off
    else
      handle_ac windfree
    fi
  elif [ "$2" -ge 1005 ]; then
    if [ "$1" -lt 200 ]; then
      handle_ac down
    elif [ "$1" -lt 434 ]; then
      handle_ac refresh
    elif [ "$1" -lt 597 ]; then
      handle_ac up
    elif [ "$1" -lt 816 ]; then
      handle_ac 23
    else
      handle_ac 24
    fi
  elif [ "$2" -le 160 ]; then
    handle_ac refresh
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
  TOUCH_DEV="$(find_touch_device)"
  if [ -z "$TOUCH_DEV" ]; then
    log "AVISO: Dispositivo touchscreen não encontrado; botões desativados."
    return 1
  fi
  log "Touch ativo em $TOUCH_DEV."
  (
    trap - INT TERM
    exec 3< "$TOUCH_DEV" || exit 1
    LAST_X=-1
    LAST_Y=-1
    LAST_ACT=0
    while true; do
      RAW="$(read_event_words)" || { sleep 2; continue; }
      set -- $RAW
      [ $# -ge 8 ] || { sleep 1; continue; }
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
            LAST_ACT="$NOW"
            lock 60 || true
            handle_touch "$LAST_X" "$LAST_Y"
            unlock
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

# --- Sistema ------------------------------------------------------------------------

disable_ui_and_light() {
  log "Parando interface da Amazon e desativando screensaver..."
  stop lab126_gui 2>/dev/null || initctl stop lab126_gui 2>/dev/null || true
  stop framework 2>/dev/null || /etc/init.d/framework stop 2>/dev/null || true
  sleep 2

  lipc-set-prop com.lab126.powerd preventScreenSaver 1 2>/dev/null || true
  apply_brightness "$(get_saved_brightness)"
}

wifi_connected() {
  [ "$(lipc-get-prop com.lab126.wifid cmState 2>/dev/null)" = "CONNECTED" ] &&
    ifconfig wlan0 2>/dev/null | grep -q 'inet addr:'
}

# O Wi-Fi fica ligado para o toque responder rápido; aqui só religa se caiu
wifi_ready() {
  wifi_connected && return 0
  log "Ligando Wi-Fi..."
  lipc-set-prop com.lab126.cmd wirelessEnable 1 2>/dev/null || true
  ELAPSED=0
  while [ "$ELAPSED" -lt "$WIFI_TIMEOUT" ]; do
    if wifi_connected; then
      sleep 2
      log "Wi-Fi conectado (${ELAPSED}s)."
      return 0
    fi
    sleep 1
    ELAPSED=$((ELAPSED + 1))
  done
  log "ERRO: Timeout aguardando Wi-Fi (${WIFI_TIMEOUT}s)."
  return 1
}

self_update() {
  [ "$AUTO_UPDATE" = "1" ] || return 0
  INSECURE=""
  [ "$CURL_INSECURE" = "1" ] && INSECURE="-k"
  rm -f "$TMP_SCRIPT"
  curl $INSECURE -fsSL -H "Cache-Control: no-cache" --connect-timeout 15 --max-time 45 \
    -o "$TMP_SCRIPT" "$PAGES_BASE_URL/dash.sh?t=$(date +%s)" 2>/dev/null || return 0

  REMOTE="$(sed -n 's/^DASH_VERSION=\([0-9][0-9]*\)$/\1/p' "$TMP_SCRIPT" | head -n 1)"
  if [ "${REMOTE:-0}" -le "$DASH_VERSION" ] || ! sh -n "$TMP_SCRIPT" 2>/dev/null; then
    rm -f "$TMP_SCRIPT"
    return 0
  fi

  log "OTA: aplicando versão $REMOTE do dash.sh e reiniciando..."
  stop_touch_listener
  mv -f "$TMP_SCRIPT" "$SELF_SCRIPT"
  sync
  exec /bin/sh "$SELF_SCRIPT"
}

# --- Execução principal -----------------------------------------------------------------

kill_dash_pid "$TOUCH_PID_FILE"
kill_dash_pid "$PID_FILE"
printf '%s\n' "$$" > "$PID_FILE"
unlock
rm -f "$STATE_FILE"

log "=== Iniciando controle do ar (versão $DASH_VERSION) ==="
if [ -r "$CONF_FILE" ]; then
  . "$CONF_FILE"
else
  log "ERRO: $CONF_FILE não existe; rode deploy-kindle.sh no PC."
fi
disable_ui_and_light
setup_fbink
wifi_ready
fetch_state
render_screen
start_touch_listener

LAST_OTA=0
while true; do
  trim_log
  NOW="$(date +%s)"
  if [ $((NOW - LAST_OTA)) -ge "$OTA_SECONDS" ]; then
    LAST_OTA="$NOW"
    if lock 60; then
      wifi_ready && self_update
      unlock
    fi
  fi

  # Em segundo plano + wait, para o sinal de parada ser atendido na hora
  sleep "$STATUS_SECONDS" &
  wait $!

  kill -0 "$TOUCH_PID" 2>/dev/null || start_touch_listener
  if lock 60; then
    refresh_if_changed
    unlock
  fi
done
