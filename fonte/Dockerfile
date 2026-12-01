# Imagem de produção do Pugoticloud com o app web já compilado (build leve para o Zima).
FROM node:22-alpine
ENV NODE_ENV=production PUGOTICLOUD_HOST=0.0.0.0 PUGOTICLOUD_PORTA=3170 PUGOTICLOUD_DADOS=/dados \
    PUGOTICLOUD_WEB=/app/web/dist PUGOTICLOUD_MASTER_KEY_FILE=/run/secrets/pugoticloud_chave
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
COPY desktop/package.json desktop/
RUN npm ci --workspace @pugoticloud/server --omit=dev --include-workspace-root=false && npm cache clean --force
COPY server/src server/src
COPY web/dist web/dist
COPY scripts/versionar-web.mjs scripts/versionar-web.mjs
RUN node scripts/versionar-web.mjs web/dist
WORKDIR /app/server
EXPOSE 3170
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3170/api/saude || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "--max-old-space-size=160", "src/main.ts"]
