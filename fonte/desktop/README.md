# Pugoticloud Desktop

Prévia para CachyOS e Windows 11. Fluxo implementado: informar o servidor, autorizar o computador pelo Pugotilab Auth no navegador e selecionar uma pasta local e as pastas remotas. Preferências são persistidas; a credencial fica no Secret Service do Linux ou no Windows Credential Manager.

A versão 0.4 sincroniza nos dois sentidos (ver "Motor de sincronização" abaixo), com ícone na bandeja. Ainda não tem início automático configurável, atualização automática nem arquivos sob demanda.

## Executar

Instale Node.js 22.18 ou superior, Rust estável e os [pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/). No CachyOS são necessários WebKitGTK 4.1, GTK 3, bibliotecas de desenvolvimento e um Secret Service ativo e desbloqueado. No Windows 11, instale Microsoft C++ Build Tools e WebView2.

Na pasta `fonte`:

```sh
npm ci
npm run desktop:dev
```

O servidor informado precisa oferecer `/api/desktop/config` com protocolo 1 e ter o Pugotilab Auth configurado. A release anterior do servidor não suporta o novo fluxo. Use o endereço da instalação, sem caminho: `https://cloud.pugotilab.com`, por exemplo. HTTP só é aceito para loopback no desenvolvimento.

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

## Motor de sincronização

`src-tauri/src/sync.rs`. Cada ciclo compara três estados: a base (último estado confirmado), o disco local e a nuvem.

- **Disco local:** a varredura só lê metadados. O hash de cada arquivo fica em `cache_local` com uma marca (tamanho, mtime e, no Unix, ctime, inode e dispositivo); só arquivos novos ou com marca diferente são relidos. Arquivos alterados há menos de 2 s são lidos sem entrar no cache. Arquivo ilegível ou mudando durante a leitura é pulado naquele ciclo.
- **Nuvem:** o estado por id fica na tabela `remoto` e é atualizado por `/api/mudancas` a partir do cursor `seq`. O inventário completo (`/api/desktop/inventario`) roda na primeira vez, a cada 24 h, quando o cursor do servidor volta (servidor restaurado de backup) e quando uma pasta sai da lixeira, porque o feed registra só a pasta e não os filhos.
- **Nomes:** nomes incompatíveis com Windows/Linux, itens cujo pai está na lixeira e nomes que só diferem por maiúsculas ficam de fora, com aviso único na Atividade, sem interromper o ciclo.
- **Gatilhos:** um observador recursivo (`notify`) acorda o ciclo 3 s depois de uma alteração local; sem ele, o ciclo roda a cada 60 s.
- **Falhas:** erro num arquivo vai para a Atividade e o ciclo segue. Rede, servidor, sessão, pausa e pasta local indisponível interrompem o ciclo.

## Próxima etapa

Transferências em paralelo, progresso com quantidade, velocidade e tempo restante, retomada de envios grandes, lista de conflitos e erros com "tentar de novo", aviso remoto por WebSocket, início automático configurável e instalador validado no Windows 11. O plano completo está em [desktop.md](../../docs/desktop.md).
