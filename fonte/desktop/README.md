# Pugoticloud Desktop

Prévia para CachyOS e Windows 11. Fluxo implementado: informar o servidor, autorizar o computador pelo Pugotilab Auth no navegador e selecionar uma pasta local e as pastas remotas. Preferências são persistidas; a credencial fica no Secret Service do Linux ou no Windows Credential Manager.

Esta versão ainda não transfere arquivos. Não tem bandeja, início automático ou arquivos sob demanda. O assistente informa essa limitação antes de salvar a seleção.

## Executar

Instale Node.js 22.18 ou superior, Rust estável e os [pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/). No CachyOS são necessários WebKitGTK 4.1, GTK 3, bibliotecas de desenvolvimento e um Secret Service ativo e desbloqueado. No Windows 11, instale Microsoft C++ Build Tools e WebView2.

Na pasta `fonte`:

```sh
npm ci
npm run desktop:dev
```

O servidor informado precisa oferecer `/api/desktop/config` com protocolo 1 e ter o Pugotilab Auth configurado. A release anterior do servidor não suporta o novo fluxo. Use o endereço da instalação, sem caminho: `https://pugoticloud.pugotilab.com`, por exemplo. HTTP só é aceito para loopback no desenvolvimento.

A página `/desktop/autorizar/:id` é servida pelo backend, independentemente do bundle web. O Auth deve permitir retornar à origem desse servidor. Nenhuma senha da conta é digitada dentro do aplicativo.

## Validar

Na pasta `fonte`:

```sh
npm test
npm run check -w @pugoticloud/server
npm run desktop:check
npm run build -w @pugoticloud/desktop
cargo test --locked --no-default-features --manifest-path desktop/src-tauri/Cargo.toml
npx playwright install chromium
npm run test:browser -w @pugoticloud/desktop
```

Os testes de servidor usam bancos temporários e conferem autorização, isolamento entre contas, revogação, CSRF, expiração e recusa. Os testes Rust verificam endereços e bloqueio de redirecionamentos com credenciais. O Chromium testa a página de autorização contra a API real com Auth simulado e o assistente com IPC simulado. Esses testes não comprovam a integração real com o cofre do sistema nem com o Auth publicado.

Para conferir a integração nativa, execute `cargo check --locked` dentro de `src-tauri`, com as dependências do sistema disponíveis. Para conferir só a aparência no navegador, execute `npm run dev` nesta pasta e abra `http://127.0.0.1:1420`. A prévia web não acessa arquivos locais nem credenciais.

## Compilar instaladores

Execute `npm run desktop:build` na pasta `fonte`, em cada sistema de destino. Os alvos são AppImage no Linux e NSIS no Windows. O modelo `ci/desktop.yml.example` prepara esses builds e armazena os resultados como artefatos de prévia, sem publicar uma release nem alterar produção. Para ativá-lo, copie para `.github/workflows/desktop.yml` na raiz usando um acesso GitHub autorizado a editar workflows. O login usado nesta entrega não possui o escopo `workflow`; a automação permanece desativada. Não há assinatura de código configurada.

## Dados e autorização

O diretório de configuração do sistema, identificado por `com.pugotilab.pugoticloud`, contém `conexao.json` com servidor, perfil, dispositivo e seleção de pastas. Não contém o token. O cofre usa entradas separadas por servidor e usuário. Se estiver indisponível, o app pede para desbloqueá-lo, sem salvar o segredo em texto puro.

O backend aplica a migração SQLite 3. Faça backup consistente antes de publicar. A autorização temporária dura dez minutos; a credencial do dispositivo dura noventa dias. A revogação usa `DELETE /api/desktop/dispositivos/:id`; a conta pode listar seus dispositivos por `GET /api/desktop/dispositivos`. Um dispositivo pode revogar a si mesmo, mas não aprovar outro computador.

## Próxima etapa

Implementar o motor com banco local, fila persistente, varredura inicial e sincronização bidirecional. Antes de propagar alterações, completar as precondições de criação, movimento e exclusão no servidor, a identificação estável da versão concluída e a verificação de conteúdo no download. O plano completo está em [desktop.md](../../docs/desktop.md).
