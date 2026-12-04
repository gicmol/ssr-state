#!/usr/bin/env bash
# SSR State · © 2026 bugkachu. Made by bugkachu.
# Прибирає реєстрацію мосту з усіх браузерів.
set -uo pipefail
HOST_NAME="com.grpc_state_canvas.bridge"
if [ "$(uname)" = "Darwin" ]; then
  find "$HOME/Library/Application Support" -maxdepth 4 -path "*NativeMessagingHosts/$HOST_NAME.json" -print -delete 2>/dev/null
else
  find "$HOME/.config" -maxdepth 4 -path "*NativeMessagingHosts/$HOST_NAME.json" -print -delete 2>/dev/null
fi
rm -f "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/bridge/native-host.sh"
echo "Готово: міст більше не запускається з Chrome."
