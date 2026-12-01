#!/bin/sh
# Patch compartilhar01 (30/11): injeta a interface de compartilhamento (compartilhar.js) no front publicado.
# Uso: sh compartilhar01.sh <caminho/do/dist>   (idempotente)
set -eu
DIST=$1
AQUI=$(dirname "$0")
cp "$AQUI/compartilhar.js" "$DIST/compartilhar.js"
if ! grep -q '/compartilhar.js' "$DIST/index.html"; then
  sed -i 's|</head>|<script src="/compartilhar.js" defer></script></head>|' "$DIST/index.html"
fi
grep -c '/compartilhar.js' "$DIST/index.html" | grep -qx 1
echo "compartilhar01 aplicado em $DIST"
