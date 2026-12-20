#!/bin/sh
# Atalho curto para iniciar o dashboard direto no Kindle:
#   sh /mnt/us/dashboard/go.sh
nohup sh -c 'sleep 2; killall -9 koreader.sh luajit reader.lua 2>/dev/null; sleep 1; sh /mnt/us/dashboard/dash.sh' </dev/null >/dev/null 2>&1 &
