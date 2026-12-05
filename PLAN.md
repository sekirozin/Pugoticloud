# Pugoticloud

## Estado atual

05/12/2026: atualização interna não-intrusiva no Pugoticloud Desktop (`fonte/desktop/src-tauri/src/atualizacao.rs`, `desktop.rs`, `App.svelte`): consulta `GET https://pugotilab.com/store/api/updates/cloud/<linux|windows>` com o token Bearer do dispositivo, baixa em segundo plano com verificação SHA-256 e oferece banner discreto (`Baixar` / `Mais tarde` → `Reiniciar agora` / `Ao fechar`). Antes de reiniciar, pausa novos ciclos e aguarda a sincronização em andamento terminar; no Linux faz troca atômica preservando `.anterior` e no Windows abre o instalador verificado. Testes Rust (`atualizacao::tests` 2/2), `cargo check` e build Svelte aprovados; sem deploy/release ainda.

01/12/2026: corrigido estado visual da engrenagem de Configurações no cabeçalho: fora de `/configuracoes` ficava com borda fixa e cor de destaque (`html[data-pugoti-paleta] a` sobrescrevia `.configuracoes-gatilho`, além de `.lateral a` e `.trilha a`). Agora fora de Configurações fica neutra e sem caixa igual à lupa, destacando borda/fundo/cor apenas com `aria-current="page"`; clicar novamente na engrenagem dentro de Configurações também volta para a tela anterior de arquivos. Check 0/0, 13 testes web, build e Chromium aprovados; prévia 3171 atualizada, sem deploy.

01/12/2026: Aparência inclui modos Sistema/Claro/Escuro e paletas Lima/Laranja/Brasa/Neon/Volt/Selva/Ouro, mesmos tokens do pugoti-conta.js do Read/List, adaptados às variáveis Cloud (temas.css). Aplicação imediata, preferências locais pugoti-tema/pugoti-paleta, sincronização entre abas da mesma origem e acompanhamento do sistema. Não sincroniza ainda com preferences do Auth; UI informa salvamento neste navegador. Check/build e Chromium aprovados (14 combinações, persistência, sistema dinâmico e mobile); prévia 3171 atualizada, sem deploy.

01/12/2026: lateral contextual em Configurações (Aparência, Dispositivos, Voltar aos arquivos); dispositivos usa /configuracoes/dispositivos, preservando /dispositivos como entrada compatível. Lateral de todo o Cloud inicia recolhida só com ícones, botão de três traços expande; rótulos acessíveis e títulos preservados. Mobile mantém faixa de ícones e expansão sobreposta. Check/build, 13 testes web e Chromium 1280/390/320 px aprovados (contexto, categoria ativa, reload, retorno, expansão e limites). Prévia nativa 3171 atualizada; sem deploy.

01/12/2026: correção solicitada: Configurações deve sempre ser uma página/seção dedicada, como no Read, nunca modal. Cloud agora tem rota /configuracoes com Aparência e Dispositivos; engrenagem mantém posição entre Pesquisa e Avatar. Substitui o painel modal anterior. Check/build e Chromium (navegação, reload direto, histórico, persistência e mobile) aprovados. Prévia 3171 atualizada; sem deploy.

01/12/2026: cabeçalho web agrupa Pesquisa → Configurações → Avatar à direita, sem margens automáticas separando os botões. Configurações abre painel próprio com visualização lista/grade persistida e gerenciamento de dispositivos. Check 0/0, build e Chromium 1280/390/320 px aprovados (ordem, proximidade, limites, persistência e Esc). Prévia 3171 atualizada; sem deploy.

01/12/2026: pesquisa web segue o padrão Pugotilab: lupa e Ctrl+Y (Cmd+Y), janela sobre a página com resultados ao digitar, abertura de pasta/prévia, Esc/clique fora e navegação por setas/Enter/Tab com foco contido. Atalho preserva refazer em campos editáveis. Debounce de 250 ms e descarte de respostas atrasadas; não muda a pasta enquanto pesquisa. Substitui o campo inline/atalhos anteriores. Check 0/0, build e Chromium desktop/mobile aprovados (incluindo corrida de respostas, vazio, foco e abertura de pasta com API simulada). Prévia nativa http://127.0.0.1:3171 atualizada e saudável; Docker indisponível nesta máquina. Sem deploy.

01/12/2026: menu de conta web alinhado ao pedido do usuário: avatar/nome, Perfil e Logout em dropdown. Perfil abre o Auth com retorno para a página atual; logout mantém confirmação própria quando há envios. Fecha ao clicar fora ou usar Escape; setas e Tab funcionam. Check/build aprovados e verificação Chromium em desktop/mobile (390 px), incluindo fluxo de logout interceptado sem afetar a conta real. Prévia local em http://127.0.0.1:3171; sem publicação no Zima.

01/12/2026 (noite): importação Nextcloud → Pugoticloud terminou incompleta (56.293 de 111.897 arquivos; 40,4 de 111,3 GB). Causa: 904 "database is locked" (importador e servidor no mesmo SQLite com o Zima sobrecarregado); 656 caíram em pastas e o script pulava a subárvore inteira. Correção em `fonte/server/src/importar.ts`: repete com espera crescente quando o banco está ocupado e aceita lista de pastas de topo. Divisão decidida com o usuário: as 15 pastas que existem em `~/Nextcloud` do PC (Codex, Homelab, Softwares…) vão pelo Pugoticloud Desktop 0.4 (instalado em ~/.local/opt/pugoticloud, início automático no lugar do cliente Nextcloud, que foi fechado e tirado do autostart); 3D, Cloud, Games, Imagens, Isos e Midias (só existem no Zima) vão pelo importador. No Zima, a unidade transitória `pugoticloud-importacao-espera` aguarda o fim do backup rclone e de builds e carga < 3, e então recria `pugoticloud-importacao` (imagem pugoticloud:20261201, --memory 700m, rede none) só com essas pastas. Log em /DATA/AppData/pugoticloud-importacao/espera.log; importador original guardado como importar.ts.20261201-original.

01/12/2026: front web reescrito em Svelte 5 a partir do zero em `fonte/web/src` (o fonte original nunca esteve no repositório). Cobre explorador, compartilhados, lixeira, busca, dispositivos, detalhes (versões, links públicos com senha, pessoas), mover, prévia, painel de envios e página pública. Validação: svelte-check 0/0, build, 12 testes web, 13 do servidor e roteiro Playwright ponta a ponta contra servidor descartável. Por decisão do usuário (01/12), cabeçalho da pasta, lista (sem caixas de seleção, datas relativas, grade) e busca (ao digitar, atalho /) seguem o visual da versão anterior em produção; tema e barra lateral seguem a reescrita. Detalhes em docs/web.md. Patches de `fonte/web/patches/` estão obsoletos (LEIA-ME.md; remoção aguarda aprovação). Prévia nativa em http://127.0.0.1:3171, login de desenvolvimento (sekiro ou ana), dados em .dev/cache-preview/dados. **Sem deploy:** publicar só com aprovação, backup e rollback (`npm run build -w @pugoticloud/web` e depois a imagem Docker, que copia `web/dist`).

30/11/2026: correção local da política de cache, pendente de aprovação para produção. HTML no-store, assets revalidam e build Docker versiona URLs de recursos pelo SHA-256 depois dos patches. Regressão Chromium reproduz bundle legado immutable em cache e valida navegação normal, preservando aba ativa. 13 testes e TypeScript aprovados; docs/cache-atualizacoes.md contém contrato e limites. Prévia nativa http://127.0.0.1:3171, usuário sekiro, dados isolados em .dev/cache-preview; Docker não está disponível nesta máquina. O relato de Ctrl+F5 não prova sozinho a causa específica do perfil original.

30/11/2026: diagnóstico do retorno à homepage: o túnel deve encaminhar cloud.pugotilab.com para HTTP 192.168.1.3:8088; o proxy encaminha ao contêiner na 3170. O acesso público HTTP não era promovido a HTTPS e enviava ao Auth um return=http://..., rejeitado por safeReturnUrl com fallback para a homepage. Correção no bloco Nginx do Cloud: redirecionamento 308 quando X-Forwarded-Proto=http, preservando host, caminho e consulta. Publicado no proxy do Zima com backup da configuração anterior em /tmp/pugoticloud-proxy-20261201022448/before.conf; nginx -t aprovado e reload sem reiniciar o app. Validado publicamente: HTTP retorna 308 para HTTPS preservando consulta; HTTPS entrega Pugoticloud e domínio principal mantém homepage. Falta confirmação do usuário com sua sessão real.

Avatar desktop: implementação adicional busca a imagem no Auth pela sessão validada, sem redirecionamentos, com limite de 500 KB e tipos raster restritos; entrega dados da foto por /api/eu autenticado. Ainda pendentes teste integrado específico, publicação com backup e conferência real da foto. A URL isolada não resolvia o cookie ausente no desktop. Retorno de foco está em 04335b2; ProgressAI instalado no Windows, scripts dependem de Linux.

27/11/2026: desktop 0.3 ganhou uma área de trabalho persistente inspirada no cliente Nextcloud, com Status, Pastas, Atividade e Configurações. O fluxo de autorização agora solicita login novo (`prompt=login`) mesmo quando o navegador já possui sessão. `sekiro` é administrador explícito por configuração separada da lista de usuários liberados, e o papel aparece no cliente. O avatar do perfil Pugotilab é preservado e exibido na área da conta, com a inicial como fallback. O motor de sincronização continua como próxima etapa; esta versão organiza e expõe o estado real sem simular transferências.

27/11/2026: corrigida a origem do avatar no acesso por dispositivo: migração 4 guarda no usuário a URL validada recebida do Pugotilab Auth e `/api/eu` a devolve também para tokens desktop. O retorno `pugoticloud://autorizado` foi registrado no instalador; após a confirmação no navegador, a instância única existente é restaurada e recebe foco. O polling permanece como fallback.

27/11/2026: assistente desktop 0.2 simplificado a partir dos padrões públicos do Nextcloud Desktop, sem REA. Servidor oficial fica pré-configurado e recolhido em "Outro servidor"; conexão e abertura do Auth foram unificadas; seleção de pastas ganhou texto direto; e uma tela final real explica o estado salvo e que a sincronização ainda será implementada. Instalador Windows validado e instalado localmente. Verificação Svelte e 2 testes Chromium aprovados.

27/11/2026: primeira etapa do desktop para CachyOS e Windows 11 implementada. Fluxo solicitado: escolher servidor → entrar pelo Pugotilab Auth no navegador → escolher o que sincronizar e a pasta local. Fonte Tauri/Svelte/Rust em `fonte/desktop`; migração 3 e autorização por dispositivo no servidor. A interface salva e recupera preferências, mas ainda não transfere arquivos.

## Decisões

- Servidor configurável antes do login; HTTPS obrigatório fora do loopback.
- Login pelo navegador com código de confirmação, credencial revogável por dispositivo e armazenamento no cofre do sistema.
- Escolha entre todas as pastas ou pastas específicas, incluindo subpastas.
- Toda autorização de um novo dispositivo exige credenciais novamente; a sessão existente no navegador não é revogada.
- `PUGOTICLOUD_ADMINISTRADORES` define administradores sem conceder acesso a contas fora de `PUGOTICLOUD_USUARIOS`; valor inicial: `sekiro`.
- Primeira versão futura usará arquivos completos no disco; arquivos sob demanda serão posteriores.
- Push do código autorizado pelo usuário ao concluir. Publicação da API em produção é uma etapa separada, com backup e aprovação.

## Validação

Testes de servidor, TypeScript, compilação da interface e checagem nativa Rust. Testes de Chromium cobrem autorização com Auth simulado e assistente com IPC simulado. Ver comandos e limites em `fonte/desktop/README.md`. O ambiente CachyOS precisou de WebKitGTK extraído em `.dev/native` para a checagem nativa, sem instalar pacotes no sistema. Rust foi instalado no perfil do usuário, sem alterar o PATH do shell.

Resultado local: 6 testes Node, 2 testes Rust e 2 testes Chromium aprovados; Svelte sem erros ou avisos. Schemas gerados pelo Tauri ficam fora do versionamento, assim como binários e caches. A automação de builds está como modelo em `fonte/desktop/ci/desktop.yml.example`: o GitHub recusou a criação de workflows porque o login atual não tem o escopo `workflow`. Nenhum build remoto foi executado; ativação e instaladores permanecem pendentes.

## Próximos passos

1. Validar a prévia nativa e o cofre de credenciais em CachyOS e Windows 11.
2. Preparar publicação da API com backup da migração 3 e validar o Auth real.
3. Implementar precondições seguras na API e o motor de sincronização com fila persistente, retomada e conflitos.
4. Acrescentar bandeja, início automático e distribuição assinada.

## Último handoff

Codex, 27/11/2026: conexão desktop simplificada e instalada no Windows como 0.2; próximo passo continua sendo o motor de sincronização.

Codex, 27/11/2026: assistente desktop e autorização por dispositivo preparados; próxima implementação é o motor de sincronização. Código e estado devem ser enviados ao GitHub antes da atualização do AIcontext, conforme pedido do usuário.
