#!/usr/bin/env bash
# SSR State · © 2026 bugkachu. Made by bugkachu.
# Реєструє міст у Chrome (native messaging), щоб вкладка SSR State запускала його сама.
# Запускати один раз. Якщо перенесеш папку grpc-devtools — запусти ще раз.
set -euo pipefail

HOST_NAME="com.grpc_state_canvas.bridge"
EXT_ID="phbnefjdaeemlnmmpgbcpjmhdmgddcgp"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Node: Chrome, запущений з Dock, не бачить PATH від Homebrew — тому шлях до node фіксуємо явно
NODE="$(command -v node || true)"
CANDIDATES=(/opt/homebrew/bin/node /usr/local/bin/node /opt/homebrew/opt/node/bin/node /usr/local/opt/node/bin/node
            "$HOME/.volta/bin/node" "$HOME/.asdf/shims/node" /usr/bin/node)
if command -v brew >/dev/null 2>&1; then CANDIDATES+=("$(brew --prefix 2>/dev/null)/bin/node"); fi
# nvm / fnm: беремо найновішу встановлену версію
for d in "$HOME"/.nvm/versions/node/*/bin "$HOME"/.local/share/fnm/node-versions/*/installation/bin; do
  [ -x "$d/node" ] && CANDIDATES+=("$d/node")
done
for c in "${CANDIDATES[@]}"; do [ -z "$NODE" ] && [ -x "$c" ] && NODE="$c"; done
if [ -z "$NODE" ]; then
  echo "✗ Node.js не знайдено."
  if ! command -v brew >/dev/null 2>&1; then
    echo "  Homebrew теж не знайдено. Встанови Node.js інсталятором з https://nodejs.org (LTS, .pkg) і запусти ./install.sh ще раз."
  else
    echo "  Homebrew є ($(command -v brew)), але node він не поставив. Запусти: brew install node"
    echo "  і подивись, чи немає помилок (часто це 'Permission denied' — тоді простіше поставити .pkg з https://nodejs.org)."
  fi
  exit 1
fi
MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
if [ "$MAJOR" -lt 18 ]; then
  echo "✗ Потрібен Node.js 18+, а знайдено $("$NODE" -v) ($NODE). Онови: brew upgrade node"
  exit 1
fi

WRAPPER="$DIR/bridge/native-host.sh"
cat > "$WRAPPER" <<SH
#!/usr/bin/env bash
exec "$NODE" "$DIR/bridge/native-host.js" "\$@" 2>>"$DIR/bridge/native-host.log"
SH
chmod +x "$WRAPPER"

MANIFEST=$(cat <<JSON
{
  "name": "$HOST_NAME",
  "description": "SSR State bridge by bugkachu",
  "path": "$WRAPPER",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
JSON
)

if [ -n "${NMH_DIRS:-}" ]; then
  IFS=':' read -r -a TARGETS <<< "$NMH_DIRS"
elif [ "$(uname)" = "Darwin" ]; then
  AS="$HOME/Library/Application Support"
  TARGETS=("$AS/Google/Chrome" "$AS/Google/Chrome Beta" "$AS/Google/Chrome Canary" "$AS/Chromium"
           "$AS/BraveSoftware/Brave-Browser" "$AS/Microsoft Edge" "$AS/Arc/User Data")
  for i in "${!TARGETS[@]}"; do TARGETS[$i]="${TARGETS[$i]}/NativeMessagingHosts"; done
else
  C="$HOME/.config"
  TARGETS=("$C/google-chrome/NativeMessagingHosts" "$C/google-chrome-beta/NativeMessagingHosts"
           "$C/chromium/NativeMessagingHosts" "$C/BraveSoftware/Brave-Browser/NativeMessagingHosts"
           "$C/microsoft-edge/NativeMessagingHosts")
fi

installed=0
for t in "${TARGETS[@]}"; do
  parent="$(dirname "$t")"
  # ставимо лише для браузерів, які є на цьому компʼютері
  if [ -d "$parent" ] || [ -n "${NMH_DIRS:-}" ]; then
    mkdir -p "$t"
    printf '%s\n' "$MANIFEST" > "$t/$HOST_NAME.json"
    echo "✓ $t/$HOST_NAME.json"
    installed=$((installed + 1))
  fi
done

if [ "$installed" -eq 0 ]; then
  echo "✗ Не знайдено жодного браузера на основі Chrome. Встанови Chrome і запусти ./install.sh ще раз."
  exit 1
fi

echo
echo "Готово. Node: $NODE ($("$NODE" -v))"
echo "Далі: chrome://extensions → натисни ↻ у SSR State → закрий і відкрий DevTools."
echo "Міст запускатиметься сам, коли відкриваєш вкладку SSR State."
