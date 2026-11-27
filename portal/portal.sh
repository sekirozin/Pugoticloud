#!/bin/sh
# publicar | desfazer o bloco do Pugoticloud no nginx do pugotilab-portal
set -e; export DOCKER_CONFIG=/tmp/dc; D=$(dirname "$0")
case "$1" in
  publicar) f=default.conf.novo ;;
  desfazer) f=default.conf.antes ;;
  *) echo "uso: $0 publicar|desfazer"; exit 1 ;;
esac
docker cp "$D/$f" pugotilab-portal:/etc/nginx/conf.d/default.conf
docker exec pugotilab-portal nginx -t && docker exec pugotilab-portal nginx -s reload && echo "portal: $1 ok"
