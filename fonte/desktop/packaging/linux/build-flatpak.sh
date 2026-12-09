#!/usr/bin/env bash
set -euo pipefail

DESKTOP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BIN_PATH="${1:-${PUGOTICLOUD_BIN:-$DESKTOP_DIR/src-tauri/target/release/pugoticloud-desktop}}"
EXTRA_LIBS_DIR="${2:-${PUGOTICLOUD_EXTRA_LIBS:-}}"
OUT_DIR="${3:-$DESKTOP_DIR/dist-flatpak}"
WORK_DIR="${BUILD_DIR:-$DESKTOP_DIR/build-flatpak}"
APP_ID="com.pugotilab.pugoticloud"

if [ ! -f "$BIN_PATH" ]; then
  echo "ERRO: binário pugoticloud-desktop não encontrado em $BIN_PATH" >&2
  exit 1
fi

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR/src/extra-libs" "$OUT_DIR"

cp "$BIN_PATH" "$WORK_DIR/src/pugoticloud-desktop-bin"
chmod +x "$WORK_DIR/src/pugoticloud-desktop-bin"

if [ -n "$EXTRA_LIBS_DIR" ] && [ -d "$EXTRA_LIBS_DIR" ]; then
  cp -a "$EXTRA_LIBS_DIR"/*.so* "$WORK_DIR/src/extra-libs/" 2>/dev/null || true
fi

cp "$DESKTOP_DIR/packaging/linux/${APP_ID}.desktop" "$WORK_DIR/src/"
cp "$DESKTOP_DIR/packaging/linux/${APP_ID}.metainfo.xml" "$WORK_DIR/src/"
cp "$DESKTOP_DIR/src-tauri/icons/icon.svg" "$WORK_DIR/src/${APP_ID}.svg"
cp "$DESKTOP_DIR/src-tauri/icons/32x32.png" "$WORK_DIR/src/icon-32.png"
cp "$DESKTOP_DIR/src-tauri/icons/128x128.png" "$WORK_DIR/src/icon-128.png"
cp "$DESKTOP_DIR/src-tauri/icons/128x128@2x.png" "$WORK_DIR/src/icon-256.png"

cat > "$WORK_DIR/src/pugoticloud-desktop" <<'EOF'
#!/bin/sh
export LD_LIBRARY_PATH="/app/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
exec /app/lib/pugoticloud-desktop-bin "$@"
EOF
chmod +x "$WORK_DIR/src/pugoticloud-desktop"

cat > "$WORK_DIR/${APP_ID}.yml" <<EOF
app-id: ${APP_ID}
runtime: org.gnome.Platform
runtime-version: '47'
sdk: org.gnome.Sdk
command: pugoticloud-desktop
finish-args:
  - --share=ipc
  - --socket=fallback-x11
  - --socket=wayland
  - --device=dri
  - --share=network
  - --filesystem=home
  - --talk-name=org.kde.StatusNotifierWatcher
  - --talk-name=org.freedesktop.Notifications
  - --talk-name=org.freedesktop.secrets
modules:
  - name: pugoticloud
    buildsystem: simple
    build-commands:
      - install -Dm755 pugoticloud-desktop /app/bin/pugoticloud-desktop
      - install -Dm755 pugoticloud-desktop-bin /app/lib/pugoticloud-desktop-bin
      - |
        for f in extra-libs/*.so*; do
          if [ -e "\$f" ]; then
            cp -a "\$f" /app/lib/
          fi
        done
      - install -Dm644 ${APP_ID}.desktop /app/share/applications/${APP_ID}.desktop
      - install -Dm644 ${APP_ID}.metainfo.xml /app/share/metainfo/${APP_ID}.metainfo.xml
      - install -Dm644 ${APP_ID}.svg /app/share/icons/hicolor/scalable/apps/${APP_ID}.svg
      - install -Dm644 icon-32.png /app/share/icons/hicolor/32x32/apps/${APP_ID}.png
      - install -Dm644 icon-128.png /app/share/icons/hicolor/128x128/apps/${APP_ID}.png
      - install -Dm644 icon-256.png /app/share/icons/hicolor/256x256/apps/${APP_ID}.png
    sources:
      - type: dir
        path: src
EOF

flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
flatpak-builder --user --force-clean --install-deps-from=flathub \
  --repo="$WORK_DIR/repo" "$WORK_DIR/build" "$WORK_DIR/${APP_ID}.yml"

BUNDLE_FILE="$OUT_DIR/Pugoticloud_Beta_x86_64.flatpak"
rm -f "$BUNDLE_FILE"
flatpak build-bundle "$WORK_DIR/repo" "$BUNDLE_FILE" "${APP_ID}"

# Validação local do bundle + bibliotecas dentro do sandbox
flatpak install --user -y --reinstall "$BUNDLE_FILE"
MISSING_LIBS="$(flatpak run --command=sh "${APP_ID}" -c 'LD_LIBRARY_PATH="/app/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" ldd /app/lib/pugoticloud-desktop-bin | grep "not found" || true')"
if [ -n "$MISSING_LIBS" ]; then
  echo "ERRO: bibliotecas ausentes dentro do Flatpak:" >&2
  echo "$MISSING_LIBS" >&2
  exit 1
fi
echo "Validação ldd dentro do Flatpak OK (nenhuma biblioteca ausente)"

(cd "$OUT_DIR" && sha256sum "$(basename "$BUNDLE_FILE")" | tee "$(basename "$BUNDLE_FILE").sha256" && sha256sum -c "$(basename "$BUNDLE_FILE").sha256")
echo "Pacote Flatpak gerado: $BUNDLE_FILE"
