# Interface web (fonte/web)

O front do Pugoticloud é um app Svelte 5 (runes) com Vite e TypeScript estrito. Ele foi reescrito em 01/12/2026: o fonte original nunca esteve no repositório, e até então só existia o bundle publicado, corrigido com os patches de `fonte/web/patches/`. Esses patches agora estão obsoletos (ver abaixo).

## Comandos

Execute em `fonte/web`, depois de `npm install` em `fonte`:

| Comando | O que faz |
| --- | --- |
| `npm run check` | `svelte-check`: tipos e acessibilidade, com 0 erros e 0 avisos esperados |
| `npm run build` | gera `web/dist`, que o servidor serve e o Dockerfile copia |
| `npm test` | testes puros em Node (rotas, formatação, contas da fila de envios) |
| `npm run dev` | Vite com proxy de `/api` (incluindo WebSocket) para `127.0.0.1:3170` |

Para testar ponta a ponta sem tocar em produção, suba o servidor com dados descartáveis e login de desenvolvimento:

```sh
PUGOTICLOUD_DADOS=/tmp/pcl-dados PUGOTICLOUD_LOGIN_DEV=1 PUGOTICLOUD_USUARIOS=sekiro,ana \
PUGOTICLOUD_PORTA=3179 node --disable-warning=ExperimentalWarning server/src/main.ts
```

## Organização

| Arquivo | Papel |
| --- | --- |
| `src/api.ts` | cliente da API: tipos, `ErroApi` (`message`, `status`), `x-pugoti: 1` em toda chamada |
| `src/rotas.ts` | rotas por pathname: `/`, `/pasta/:id`, `/compartilhados`, `/lixeira`, `/busca?q=`, `/dispositivos`, `/l/:token[/:pasta]` |
| `src/estado.svelte.ts` | estado global (`app`), navegação com pushState, sessão e tempo real (WebSocket → `/api/mudancas`; cada lote incrementa `app.versao`) |
| `src/ui.svelte.ts` | camadas sobrepostas: prévia, painel de detalhes, diálogo de mover, menu de contexto |
| `src/avisos.svelte.ts` | toasts e diálogos `confirmar`/`perguntar` baseados em promessa |
| `src/acoes.ts` | ações compartilhadas entre telas (nova pasta, renomear, excluir, mover, baixar, menu do item) |
| `src/envios.svelte.ts` + `envios-logica.ts` | fila de envios: blocos de 4 MiB com SHA-256, deduplicação, retomada, pausa e cancelamento, árvore de pastas arrastada; as contas puras ficam em `envios-logica.ts` |
| `src/formato.ts` | tamanhos, datas, plural, tipo do arquivo e validação de nome |
| `src/componentes/` | telas e peças: `Layout`, `Explorador`, `ListaItens`, `Compartilhados`, `Lixeira`, `Busca`, `Dispositivos`, `Detalhes`, `DialogoMover`, `Previa`, `PainelEnvios`, `Publico`, `Menu`, `Dialogo`, `Avisos`, `Login` |

As telas recarregam quando `app.versao` muda. Assim, alterações feitas em outra aba, no desktop ou por quem tem compartilhamento aparecem sem recarregar a página.

## Regras do código

- **CSP** (`style-src 'self'`, `script-src 'self'`): nada de `style="..."` estático nem `{@html}`. Valores dinâmicos usam `style:prop={...}`. Todo o CSS fica em `src/estilo.css`, sem `<style>` nos componentes.
- **Senha de link público:** vai sempre no cabeçalho `x-senha-link`, nunca na URL. Com senha, prévia e download usam `fetch` + `Blob`, porque `<img src>` não manda cabeçalho.
- **Imports:** com extensão `.ts`; tipos com `import { type X }` (`verbatimModuleSyntax`).
- **Escape:** quem trata a tecla chama `preventDefault()`, e as camadas de baixo ignoram eventos com `defaultPrevented`. O diálogo fica por cima de mover/detalhes/prévia.

## Pugotitext (arquivos de texto)

Arquivos de texto e código (`.txt`, `.md`, `.py`, `.json`, `.sh`… e mime `text/*`, até 5 MiB) abrem no **Pugotitext**, a mesma janela de notas do Pugotitasks, com os modos **Interagir** (só Markdown: caixas `- [ ]` clicáveis que salvam na hora, barra "X de Y concluídas", seções recolhíveis pelo título, botão Copiar nos blocos de código), **Ler** (formatado; código com realce de sintaxe) e **Escrever** (editor CodeMirror, com "lado a lado"). "Novo arquivo" no cabeçalho da pasta cria um arquivo vazio: a extensão do nome escolhe a linguagem. Ctrl+S salva, Ctrl+Shift+V alterna Escrever/Interagir e Esc fecha (pede confirmação se houver alterações). Ajustes no rodapé: tema (Padrão, Pugoti Lima, Laranja, Vinho, Dracula), sugestões, modelos de código, Emmet e corretor, guardados no navegador.

- **Salvar** usa o envio em blocos normal (`texto.ts`) com a versão-base do arquivo, então cada gravação vira uma versão nova (aba Versões). Se o arquivo mudou em outro lugar depois de aberto, o servidor grava como `nome (conflito Pugotitext AAAA-MM-DD).ext` e o editor passa a apontar para a cópia; nada é sobrescrito. Texto que não é UTF-8 válido não abre (para não estragar o arquivo).
- **Editor:** `public/vendor/editor-notas.js` é o Pugoti Editor (API 1, pacote 0.2.0-beta) copiado de `Pugotitasks/public/vendor` (fonte em `Pugotitasks/tools/editor-notas`), conferido pelo SHA-256 do manifesto e carregado só ao abrir um arquivo (`editor.ts`). Para atualizar: copiar de novo os três arquivos e trocar `VERSAO` em `editor.ts`.
- **CSP:** o CodeMirror injeta `<style>`, que `style-src 'self'` bloqueia. O editor é montado num Shadow DOM, onde ele usa folhas de estilo construídas (`adoptedStyleSheets`), permitidas pela CSP; as variáveis de tema atravessam a fronteira. Teste no Chromium sem nenhuma violação.
- **Exceção ao "sem `{@html}`":** só no Pugotitext, para o HTML de `markdown.ts` (todo texto escapado, apenas tags fixas, links só http/https/mailto, cores como classe `.md-cor-*`) e para `realcarCodigo` do editor (código escapado em `<span class="tok-*">`). Testes em `test/markdown.test.ts`.

## Leitores de PDF, planilhas e Word (somente leitura)

Duplo clique (ou "Abrir no leitor" no menu e na prévia) abre o leitor certo numa janela cheia; Voltar/Esc fecha. Cada leitor é um pedaço separado do JS, baixado só ao abrir (o app principal não cresceu).

| Tipo | Arquivos | Biblioteca | Observações |
| --- | --- | --- | --- |
| PDF | `.pdf` | `pdfjs-dist` 5.4.624 (a mesma versão do leitor do Pugotiread) | Lido por partes (Range de 64 KiB) direto da nuvem; páginas desenhadas sob demanda ao rolar, até 14 canvases e 16 Mpx por canvas; camada de texto para selecionar/copiar; ir para página; zoom (botões, Ctrl +/−/0, Ctrl+roda); busca no texto (Ctrl+F, sem acento, destaque); sumário. `isEvalSupported: false` por causa da CSP. Sem senha de PDF e sem imagens JPEG 2000 (precisariam de WebAssembly). Nada é salvo no Read. |
| Planilha | `.xlsx` `.xlsm` `.xlsb` `.xls` `.ods` | SheetJS CE 0.20.3 (Apache-2.0) | Abas, colunas A/B/C…, linhas numeradas, cabeçalho fixo; valores já formatados como no arquivo (fórmulas não são recalculadas); 500 linhas por vez com "Mostrar mais"; até 200 colunas. |
| Word | `.docx` `.docm` `.dotx` | mammoth 1.13 (BSD-2) + DOMPurify 3.5 (Apache-2.0) | HTML semântico (títulos, listas, tabelas, negrito, imagens embutidas). O DOMPurify remove script/style/formulários e links `javascript:`; links externos abrem com `noopener noreferrer`; imagens só `data:`. `.doc` antigo não tem leitor (só baixar). |

Planilhas e Word são lidos inteiros no navegador, até 60 MiB. O SheetJS não está no registro do npm (a versão de lá, 0.18.5, tem vulnerabilidade conhecida). O pacote oficial está em `web/pacotes/xlsx-0.20.3.tgz`, com SHA-256 `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8`, baixado de cdn.sheetjs.com, sem dependências nem scripts de instalação. As classes CSS dos leitores usam o prefixo `leitor-` porque a lista usa o tipo do arquivo (`pdf`, `planilha`, `documento`) como classe do ícone.

## Comportamentos

- **Botão Voltar (navegador ou mouse) e janelas** (`camadas.svelte.ts`): editor, prévia, detalhes e mover ganham, ao abrir, uma entrada no histórico com a mesma URL. Voltar fecha a janela de cima e não troca a página por trás. O editor com alterações pergunta antes (Cancelar mantém aberto e devolve a entrada). Fechar pelo X/Esc retira a entrada, então não sobram passos vazios. Mudar de página fecha prévia, detalhes, mover e menu. `estado.svelte.ts` só troca a rota quando a URL muda. Com uma janela modal aberta, atalhos globais (Ctrl+Y da busca) não disparam; no editor, Ctrl+Y é refazer.

- **Visual herdado da versão anterior em produção** (decisão de 01/12): cabeçalho da pasta com Nova pasta, Enviar (destaque), Pasta e alternância lista/grade (salva em `localStorage` `pcl-visao`, a mesma chave de antes). A lista não tem caixas de seleção e mostra as colunas Modificado e Tamanho, com datas relativas (`relativo()` em `formato.ts`: "agora", "há N minutos/horas", "ontem", "há N dias" e, a partir de uma semana, a data) e cores por tipo (pasta em laranja). A busca fica no topo, com lupa e dica `/`: busca enquanto se digita (250 ms), `/` ou Ctrl+K focam o campo e campo vazio volta para Meus arquivos. Tema (claro/escuro pelo sistema) e barra lateral são os da reescrita.
- **Lista:** clique seleciona, Ctrl/Shift ampliam a seleção, duplo clique ou Enter abre, clique no vazio limpa a seleção. O ⋮ aparece ao passar o mouse (sempre visível em telas de toque). Em tela de toque, toque abre; o toque longo abre o menu do item. Atalhos de explorador: F2 renomeia, Delete exclui, Ctrl+A seleciona tudo, Esc limpa a seleção, Ctrl+C copia, Ctrl+X recorta (o item fica esmaecido), Ctrl+V cola na pasta aberta (recortar vira mover; copiar usa `POST /api/copiar`) e Alt+↑ ou Backspace sobem para a pasta de cima. Com algo copiado aparece o botão "Colar" no cabeçalho, e o menu de uma pasta ganha "Colar dentro". Copiar, recortar, mover e excluir pelo menu agem sobre toda a seleção quando o clique foi num item selecionado. A barra da seleção ocupa o lugar dos botões do cabeçalho, então a lista não se desloca entre os dois cliques de um duplo clique.
- **Arrastar:** itens podem ir para uma pasta da lista, para a trilha ou para "Meus arquivos" na barra lateral (mover para a raiz). Arquivos e pastas do computador podem ir para a tela ou para uma pasta da lista (enviar).
- **Detalhes:** abas Detalhes, Versões (arquivos), Links e Pessoas (só o dono). Um link criado mostra o endereço completo uma única vez.
- **Página pública:** 401 pede senha ("Senha incorreta" quando a senha falha), 429 pede para aguardar um minuto, 403/404/410 indicam link inválido, expirado ou revogado.

## Verificação feita em 01/12/2026

`check` com 0 erros e 0 avisos, `build` ok, 22 testes do web e 14 do servidor aprovados. O teste de navegador (Playwright/Chromium, servidor local descartável na porta 3179) cobriu:

- criar pastas, enviar 3 arquivos (um de 8,6 MB) e reenviar gerando versão;
- prévia de texto e imagem com navegação por setas;
- menu de contexto, renomear, mover pelo diálogo e arrastando, excluir e restaurar;
- busca (ao digitar e com o atalho `/`), datas relativas e alternância lista/grade persistente;
- link público com senha (errada, depois certa, com prévia via blob);
- compartilhamento com outro usuário;
- dispositivos e layout de celular (390 px, sem rolagem horizontal).

## Patches antigos

`fonte/web/patches/` (`envios01.py`, `compartilhar01.sh`, `compartilhar.js`) corrigiam o bundle minificado. O fonte novo já inclui o progresso por lote e a interface de compartilhamento, então os patches **não devem ser aplicados** em um `dist` gerado por `npm run build`. Eles seguem no repositório só como histórico, até a remoção ser aprovada.
