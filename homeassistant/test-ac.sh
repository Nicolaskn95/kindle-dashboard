#!/bin/bash
# Testa o ar pela API local do Home Assistant (usa HA_URL e HA_TOKEN do .env).
# Uso: ./test-ac.sh status | on | off | temp 23 | windfree | normal | all
#   all = roda tudo no aparelho real e devolve o ar ao estado inicial
set -uo pipefail
cd "$(dirname "$0")" || exit 1
. ./.env
ENTITY="climate.quarto_samsung_airconditioner_tp1x_da_ac_rac_01001_0000"

# O header vai por stdin para o token não aparecer na lista de processos
api() {
  local path="$1"; shift
  printf 'Authorization: Bearer %s\n' "$HA_TOKEN" |
    curl -sS --fail-with-body --max-time 30 -H @- -H 'Content-Type: application/json' "$@" "$HA_URL/api/$path"
}
state() { api "states/$ENTITY"; }
field() { state | jq -r "$1"; }
call() { # serviço [campos JSON extras]
  local data="{\"entity_id\":\"$ENTITY\"${2:+,$2}}"
  api "services/climate/$1" -d "$data" >/dev/null
}
show() {
  state | jq -r '"modo=\(.state) ambiente=\(.attributes.current_temperature)°C alvo=\(.attributes.temperature)°C preset=\(.attributes.preset_mode)"'
}
# Espera até 20s o ar confirmar o novo estado
expect() { # descrição, filtro jq, valor esperado
  local got=""
  for _ in $(seq 20); do
    got="$(field "$2")"
    [ "$got" = "$3" ] && { echo "OK     $1"; return 0; }
    sleep 1
  done
  echo "FALHOU $1 (esperado: $3, atual: $got)"
  FAILED=1
}

test_all() {
  FAILED=0
  local start mode temp preset
  start="$(state)" || { echo "Sem acesso ao Home Assistant."; return 1; }
  mode="$(jq -r .state <<<"$start")"
  temp="$(jq -r .attributes.temperature <<<"$start")"
  preset="$(jq -r .attributes.preset_mode <<<"$start")"
  if [ "$mode" = "unavailable" ] || [ "$mode" = "unknown" ]; then
    echo "O ar está indisponível."; return 1
  fi
  echo "Estado inicial: $(show)"

  restore() {
    trap - EXIT INT TERM
    echo "Restaurando o estado inicial..."
    if [ "$mode" = "off" ]; then
      call turn_off
    else
      call set_hvac_mode "\"hvac_mode\":\"$mode\""; sleep 3
      call set_preset_mode "\"preset_mode\":\"$preset\""; sleep 3
      [ "$temp" != "null" ] && call set_temperature "\"temperature\":$temp"
    fi
    sleep 5
    echo "Estado final:   $(show)"
  }
  trap restore EXIT
  trap 'exit 130' INT TERM

  call turn_on;  sleep 3
  call set_hvac_mode '"hvac_mode":"cool"';     expect "modo cool" .state cool
  call set_temperature '"temperature":24';     expect "24°C" .attributes.temperature 24
  sleep 3
  call set_temperature '"temperature":23';     expect "23°C" .attributes.temperature 23
  sleep 3
  call set_preset_mode '"preset_mode":"nano"'; expect "WindFree ligado" .attributes.preset_mode nano
  sleep 15
  call set_preset_mode '"preset_mode":"none"'; expect "WindFree desligado" .attributes.preset_mode none
  sleep 3
  call turn_off;                               expect "desligar" .state off
  sleep 10
  call turn_on;                                expect "ligar" .state cool
  restore
  return "$FAILED"
}

case "${1:-status}" in
  status)   show ;;
  on)       call turn_on ;;
  off)      call turn_off ;;
  temp)     [[ "${2:-}" =~ ^(1[6-9]|2[0-9]|30)$ ]] || { echo "Use de 16 a 30."; exit 1; }
            call set_temperature "\"temperature\":$2" ;;
  windfree) call set_preset_mode '"preset_mode":"nano"' ;;
  normal)   call set_preset_mode '"preset_mode":"none"' ;;
  all)      test_all ;;
  *)        sed -n '3,4p' "$0"; exit 1 ;;
esac
