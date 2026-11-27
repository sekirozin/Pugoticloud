# Pugoticloud para PC

Preparação da versão para CachyOS e Windows 11, em 27/11/2026. O objetivo é manter pastas locais sincronizadas com o Pugoticloud em segundo plano, com uma experiência semelhante à do cliente desktop do Nextcloud. O assistente inicial está implementado em `fonte/desktop`: servidor → Pugotilab Auth no navegador → escolha das pastas. A transferência automática ainda não está implementada.

## Primeira entrega

O usuário informa o servidor antes do login. O cliente confere produto e versão do protocolo, exige HTTPS fora do loopback e não segue redirecionamentos HTTP com credenciais. A autorização acontece no navegador, com confirmação do código mostrado no app. O servidor guarda somente hashes, e a credencial do computador fica no cofre do sistema. O assistente permite escolher uma pasta local, todas as pastas remotas ou uma seleção, salva a configuração e restaura a conexão na próxima abertura.

A migração 3 adiciona dispositivos e solicitações de autorização. Solicitações expiram em dez minutos; credenciais expiram em noventa dias ou quando revogadas. A consulta de autorização pode ser repetida após perda de resposta. A API mantém a autenticação web existente e acrescenta Bearer para o desktop. Detalhes para executar e validar estão em [README do desktop](../fonte/desktop/README.md).

Ainda faltam motor de sincronização, bandeja, inicialização automática, atualização do aplicativo e validação em computadores reais. A seleção salva não inicia transferências. A versão de produção precisa receber a API nova antes de aceitar conexões deste app.

## Experiência da primeira versão

- Conectar a conta Pugotilab pelo navegador e autorizar este computador.
- Escolher uma pasta local e as pastas remotas que serão sincronizadas.
- Sincronizar arquivos nos dois sentidos, incluindo alterações feitas enquanto o computador estiver sem internet.
- Manter um ícone na bandeja com estados de sincronizado, sincronizando, pausado, desconectado e erro.
- Mostrar atividade, progresso, velocidade, conflitos e erros com opção de tentar novamente.
- Oferecer abrir pasta, abrir Pugoticloud, pausar, retomar e sair. Fechar a janela mantém o processo na bandeja; sair encerra a sincronização.
- Oferecer inicialização com a sessão do usuário como configuração explícita.

A primeira versão usa arquivos completos no disco. Arquivos sob demanda, ícones de estado no Explorer/Dolphin e menus de compartilhamento nesses gerenciadores ficam para uma etapa posterior. Desmarcar uma pasta interrompe sua sincronização sem excluir automaticamente as cópias locais ou remotas.

A referência funcional é a [documentação do Nextcloud Desktop](https://docs.nextcloud.com/server/latest/user_manual/en/desktop/index.html). A interface seguirá a identidade do Pugoticloud.

## Arquitetura proposta

Tauri 2 com interface Svelte e um motor de sincronização em Rust. A interface exibe estado e envia comandos; o motor mantém fila, acesso ao disco, rede e reconciliação mesmo com a janela fechada. Um SQLite local registra arquivos conhecidos, versões remotas, hashes locais, operações pendentes e o cursor de mudanças. Credenciais ficam no armazenamento de segredos do sistema, fora desse banco e dos logs.

O cliente será um projeto em `fonte/desktop`, com compilação independente da interface web. O servidor e suas chaves de armazenamento continuam no Zima. O app recebe e envia arquivos pela API HTTPS.

Tauri exige dependências de WebKitGTK no Linux e usa WebView2 no Windows; os requisitos estão na [documentação oficial](https://v2.tauri.app/start/prerequisites/). A proposta precisa ser validada em CachyOS com Wayland e em Windows 11 antes de consolidar a distribuição.

## Base atual e alterações necessárias

Referência local: commit `3de95ab`. O repositório contém o backend e um patch para o bundle web. `fonte/web` ainda não contém os fontes Svelte, `index.html` ou `tsconfig.json`; a igualdade entre cópias do repositório não torna o frontend recompilável. A interface desktop independente permite avançar, mas o fonte web deve ser recuperado para manutenção do produto.

| Área | API atual | Preparação necessária |
| --- | --- | --- |
| Login | Cookies e autorização por dispositivo com expiração e revogação | Validar fluxo contra o Pugotilab Auth de produção após deploy aprovado |
| Exploração | Nós, pastas e listagem paginada | Inventário inicial consistente com as mudanças concorrentes |
| Envio | Manifesto SHA-256, blocos de até 8 MiB, deduplicação e conclusão repetível | Consulta do estado do envio e resultado com versão estável |
| Conflitos | `versaoBase` divergente gera uma cópia | Criação exclusiva e precondições para renomear, mover e excluir |
| Download | Range, ETag e seleção de versão | Manifesto ou hash integral para conferência pelo cliente |
| Mudanças | Cursor em `/api/mudancas` e aviso por WebSocket | Reconsulta periódica, recuperação de cursor e aplicação persistente |

Hoje um envio sem `versaoBase` pode criar uma nova versão de um arquivo com o mesmo nome. Verificar a existência e depois enviar não evita uma corrida: a criação exclusiva precisa ser garantida no servidor. A conclusão repetida guarda o ID do nó, mas pode devolver o estado de uma versão posterior; o cliente precisa identificar precisamente a versão que concluiu.

## Login por dispositivo

Proposta: o app solicita uma autorização temporária por HTTPS e abre uma página do Pugoticloud no navegador. A página usa a sessão Pugotilab existente, mostra o computador solicitante e permite autorizar. O app consulta o resultado com um segredo temporário próprio e recebe uma credencial revogável específica daquele dispositivo.

Os códigos devem expirar, ser de uso único e ter tentativas limitadas. A aprovação exige sessão válida, proteção CSRF e conta liberada. Tokens persistentes devem ser armazenados como hash no servidor e protegidos pelo cofre do sistema no PC. Revogar o computador deve interromper novas operações autenticadas. O fluxo não depende de copiar cookies do navegador.

## Regras do motor de sincronização

Comparar três estados: último estado confirmado, disco local e estado remoto. Alterações somente locais são enviadas; alterações somente remotas são baixadas; mudanças dos dois lados preservam ambas as cópias. Data e tamanho ajudam a selecionar candidatos, mas não bastam para comprovar igualdade de conteúdo.

Na primeira conexão, mesclar o inventário sem propagar exclusões: a ausência de um arquivo no PC novo não é uma exclusão. Capturar o cursor antes da varredura remota e reaplicar as mudanças ocorridas durante a listagem. Persistir cada lote de mudanças junto de suas tarefas antes de avançar o cursor. O WebSocket apenas antecipa a consulta; reconexão e consultas periódicas precisam funcionar sem ele.

O observador de arquivos sinaliza candidatos; varreduras periódicas recuperam eventos perdidos. Antes e depois de ler um arquivo para envio, conferir se ele mudou. Persistir a fila e as etapas dos uploads para retomar após encerramento inesperado. Downloads usam uma versão remota fixa, arquivo temporário no mesmo volume, verificação de conteúdo e substituição atômica quando não houver alteração local concorrente.

Uma remoção só pode ser propagada quando existir uma base previamente sincronizada e a pasta estiver acessível. Falha de permissão, disco desmontado ou raiz ausente pausa a tarefa. Exclusão concorrente com edição preserva o conteúdo editado e apresenta conflito. Renomeações e movimentos precisam respeitar alterações concorrentes e a ordem entre pais e filhos.

Caminhos remotos nunca podem escapar da pasta escolhida. A primeira versão não segue links simbólicos nem junctions e informa os itens ignorados. Nomes reservados do Windows, diferenças entre maiúsculas e minúsculas, normalização Unicode e limites de caminho exigem validação; nomes incompatíveis geram erro visível, sem renomeação silenciosa. O validador atual do servidor ainda não cobre todos os nomes reservados do Windows.

## Etapas de implementação

1. Preparar autenticação por dispositivo e precondições de escrita na API, com testes de isolamento, revogação e concorrência.
2. Implementar o motor isolado da interface, banco local e um ciclo completo de envio e download em pastas temporárias.
3. Acrescentar reconciliação, retomada, exclusões, renomeações e conflitos; testar dois clientes simultâneos.
4. Construir janela, seleção de pastas, atividade, bandeja e integração com o início da sessão.
5. Gerar e validar pacotes nos dois sistemas. Alvos iniciais propostos: AppImage no CachyOS e instalador NSIS no Windows 11; pacote Arch pode ser acrescentado conforme o teste local. Ver [distribuição com Tauri](https://v2.tauri.app/distribute/).

## Critérios para o primeiro piloto

- Criar, editar, mover e excluir arquivos em ambos os lados, conferindo os bytes no destino.
- Dois computadores editarem o mesmo arquivo offline e recuperarem ambas as cópias na reconexão.
- Interromper o processo durante envio e download e retomar sem publicar um arquivo parcial.
- Perder a resposta de conclusão e repetir a operação sem criar uma versão extra.
- Processar mais de mil mudanças sem saltar páginas, incluindo mudanças durante a varredura inicial.
- Testar arquivo vazio, arquivo maior que um bloco, nomes Unicode e nomes incompatíveis entre os sistemas.
- Pausar diante de disco cheio, raiz inacessível e sessão revogada, com erro compreensível.
- Validar instalação, bandeja, encerramento, reinício de sessão e retomada em CachyOS e Windows 11 reais.

O piloto começa com pastas de teste. A liberação para pastas de uso diário depende desses resultados e da recuperação demonstrada de um backup do servidor.
