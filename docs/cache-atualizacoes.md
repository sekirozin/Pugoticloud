# Atualizações sem recarga forçada

A abertura normal do Pugoticloud precisa carregar a versão atual sem Ctrl+F5,
limpeza manual de cache ou perda de trabalho numa aba já aberta.

## Contrato de publicação

- HTML: `Cache-Control: no-store`, inclusive rotas da SPA.
- Recursos estáticos: `no-cache, must-revalidate`. Estar em `/assets/` não torna um
  arquivo imutável: patches históricos usaram nomes fixos como `index-Envios01.js`.
  Desde 01/12/2026 o `dist` sai de `npm run build` (fonte Svelte em `fonte/web`, ver
  [web.md](web.md)); o Vite já põe hash nos nomes de `/assets/`. Os patches antigos
  foram removidos em 14/12/2026 (ficam no histórico do git).
- Depois do build, `node scripts/versionar-web.mjs web/dist` adiciona
  `?v=<sha256 do conteúdo>` às referências locais de JS, CSS e imagens do HTML.
  O Dockerfile executa essa etapa obrigatoriamente e falha se faltar um recurso.
  Repetir a etapa é idempotente. Não modificar o dist após construir a imagem.
- Não forçar reload, limpar cookies/storage nem atualizar abas ativas por timer.
  Os recursos novos são selecionados na próxima navegação ou recarga normal.
- Preservar recursos de versões anteriores quando houver importação tardia e
  compatibilidade de API durante a transição. Este patch não implementa uma
  política geral de retenção de releases nem resolve respostas históricas que um
  navegador possa servir sem consultar o servidor.

## Regressão obrigatória

`server/test/cache-web.test.ts` sobe o servidor real e um Chromium com cache
habilitado. Primeiro carrega o nome legado com cache imutável de um ano, deixa
um formulário preenchido, troca o conteúdo e versiona o HTML. Confirma que o
JS antigo continua em cache e que uma navegação normal carrega o novo. Verifica
que a aba não foi recarregada nem perdeu o formulário durante a atualização,
que rotas HTML não ficam em cache e que assets ausentes retornam 404.

Executar em `fonte`: `npm test -w @pugoticloud/server` e
`npm run check -w @pugoticloud/server`. Instalar Chromium com
`npx playwright install chromium` se necessário; `PQA_CHROMIUM` permite indicar
um executável já instalado. Este teste integra a suíte do servidor. Não foi
atribuído um número PQA porque o registro central não está neste checkout.

## Validação em 30/11/2026

13 testes aprovados e TypeScript sem erros. Prévia isolada, sem dados de produção,
em http://127.0.0.1:3171, usuário de desenvolvimento `sekiro`.
Sem Docker/daemon nesta máquina, a prévia roda nativamente. A política nova
aguarda aprovação para publicar no Zima. A causa específica do perfil do usuário
não foi capturada; a regra de cache imutável por pasta é uma falha comprovada.
