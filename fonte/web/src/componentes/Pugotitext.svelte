<script lang="ts">
  // Pugotitext: editor de arquivos de texto da nuvem, com os modos do Pugotitasks (Interagir, Ler, Escrever).
  // Montado só enquanto ui.editor existe (ver Layout).
  import { onDestroy, tick } from 'svelte';
  import { type No } from '../api.ts';
  import { ui } from '../ui.svelte.ts';
  import { avisar, avisarErro, avisos, confirmar, mensagemErro } from '../avisos.svelte.ts';
  import { recarregar } from '../acoes.ts';
  import { bytes } from '../formato.ts';
  import { renderMarkdown, alternarCaixaMarkdown, progressoCaixas } from '../markdown.ts';
  import { lerTexto, linguagemDoNome, salvarTexto } from '../texto.ts';
  import { aoFecharEditor } from '../camadas.svelte.ts';
  import { carregarEditor, montarNoShadow, type EditorNota, type ModuloEditor } from '../editor.ts';
  import Icone from '../Icone.svelte';

  type Modo = 'interagir' | 'ler' | 'escrever' | 'lado';
  const TEMAS = [['padrao', 'Padrão'], ['lima', 'Pugoti Lima'], ['laranja', 'Pugoti Laranja'], ['vinho', 'Pugoti Vinho'], ['dracula', 'Dracula']] as const;

  const ler = (k: string, padrao: string, validos: readonly string[]) => { try { const v = localStorage.getItem(k); return v && validos.includes(v) ? v : padrao; } catch { return padrao; } };
  const gravar = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* sem armazenamento */ } };

  const pedido = ui.editor!;
  let no = $state<No>(pedido.no);
  const somenteLeitura = pedido.somenteLeitura;
  let linguagem = $state(linguagemDoNome(pedido.no.nome));
  const markdown = $derived(linguagem === 'markdown');

  let texto = $state('');
  let original = $state('');
  let carregando = $state(true);
  let erro = $state<string | null>(null);
  let salvando = $state(false);
  let modulo = $state<ModuloEditor | null>(null);
  let cursor = $state('Ln 1, Col 1');

  let tema = $state(ler('pugoticloud-editor-tema', 'padrao', TEMAS.map(([id]) => id)));
  let sugestoes = $state(ler('pugoticloud-editor-sugestoes', 'sim', ['sim', 'nao']) === 'sim');
  let modelos = $state(ler('pugoticloud-editor-modelos', 'sim', ['sim', 'nao']) === 'sim');
  let emmet = $state(ler('pugoticloud-editor-emmet', 'sim', ['sim', 'nao']) === 'sim');
  let corretor = $state(ler('pugoticloud-editor-corretor', 'nao', ['sim', 'nao']) === 'sim');
  let maximizado = $state(ler('pugoticloud-editor-maximizado', 'nao', ['sim', 'nao']) === 'sim');
  // Interagir é o padrão do Markdown (como no Tasks); código/texto abre para escrever, ou ler se for só leitura.
  let modo = $state<Modo>('ler');

  let host = $state<HTMLDivElement | null>(null);
  let previa = $state<HTMLDivElement | null>(null);
  let editor: EditorNota | null = null;
  const recolhidos = new Set<number>();

  const alterado = $derived(texto !== original);
  const escrevendo = $derived(modo === 'escrever' || modo === 'lado');
  const progresso = $derived(markdown ? progressoCaixas(texto) : { feitas: 0, total: 0 });
  const tamanho = $derived(new TextEncoder().encode(texto).length);
  const html = $derived.by(() => {
    if (escrevendo && modo !== 'lado') return '';
    if (markdown) return renderMarkdown(texto, { interativo: modo === 'interagir' && !somenteLeitura });
    return modulo ? modulo.realcarCodigo(texto, linguagem) : '';
  });

  // Carrega o texto e o módulo do editor juntos.
  (async () => {
    try {
      const [t, m] = await Promise.all([lerTexto(no), carregarEditor()]);
      texto = original = t;
      modulo = m;
      const preferido = ler('pugoticloud-editor-modo', 'interagir', ['interagir', 'ler', 'escrever', 'lado']) as Modo;
      modo = somenteLeitura ? (markdown && preferido === 'interagir' ? 'interagir' : 'ler')
        : !t.trim() ? 'escrever'
        : markdown ? preferido
        : 'escrever';
    } catch (e) {
      erro = mensagemErro(e);
    } finally {
      carregando = false;
    }
  })();

  // Cria o editor quando o módulo e o elemento existem (o elemento fica montado em todos os modos).
  $effect(() => {
    if (!modulo || !host || editor) return;
    editor = montarNoShadow(host, modulo, {
      texto,
      linguagem,
      somenteLeitura,
      assistencia: sugestoes,
      modelos,
      corretor,
      plugins: emmet ? ['emmet'] : [],
      placeholder: 'Escreva aqui…',
      aoMudar: (t) => { texto = t; },
      aoSalvar: () => void salvar(),
      aoCursor: ({ linha, coluna, selecionados }) => { cursor = `Ln ${linha}, Col ${coluna}${selecionados ? ` (${selecionados} selecionados)` : ''}`; },
      aoAlternarVisualizacao: alternarEscrita,
    });
    if (escrevendo) editor.focar();
  });

  // Mudanças nos ajustes valem na hora e ficam salvas no navegador.
  $effect(() => { gravar('pugoticloud-editor-tema', tema); });
  $effect(() => { gravar('pugoticloud-editor-maximizado', maximizado ? 'sim' : 'nao'); });
  $effect(() => {
    gravar('pugoticloud-editor-sugestoes', sugestoes ? 'sim' : 'nao');
    gravar('pugoticloud-editor-modelos', modelos ? 'sim' : 'nao');
    editor?.definirAssistencia(sugestoes, modelos);
  });
  $effect(() => { gravar('pugoticloud-editor-emmet', emmet ? 'sim' : 'nao'); editor?.definirPlugins(emmet ? ['emmet'] : []); });
  $effect(() => { gravar('pugoticloud-editor-corretor', corretor ? 'sim' : 'nao'); editor?.definirCorretor(corretor); });
  $effect(() => { editor?.definirLinguagem(linguagem); });

  // Seções recolhíveis (clique no título) e reaplicação depois de cada redesenho.
  $effect(() => {
    void html;
    if (!previa || !markdown) return;
    tick().then(() => aplicarSecoes());
  });
  function aplicarSecoes() {
    if (!previa) return;
    let indice = 0;
    let nivelOculto: number | null = null;
    for (const el of Array.from(previa.children) as HTMLElement[]) {
      const nivel = Number(/^H([1-3])$/.exec(el.tagName)?.[1] || 0);
      if (nivel) {
        if (nivelOculto !== null && nivel <= nivelOculto) nivelOculto = null;
        el.classList.toggle('md-oculto', nivelOculto !== null);
        const recolhido = recolhidos.has(indice);
        el.classList.add('md-secao');
        el.dataset.mdSecao = String(indice++);
        el.tabIndex = 0;
        el.setAttribute('role', 'button');
        el.setAttribute('aria-expanded', String(!recolhido));
        if (nivelOculto === null && recolhido) nivelOculto = nivel;
      } else el.classList.toggle('md-oculto', nivelOculto !== null);
    }
  }

  async function cliquePrevia(e: MouseEvent) {
    const alvo = e.target as HTMLElement;
    const copiar = alvo.closest<HTMLElement>('[data-md-copiar]');
    if (copiar) {
      try { await navigator.clipboard.writeText(copiar.parentElement?.querySelector('code')?.textContent ?? ''); copiar.textContent = 'Copiado'; setTimeout(() => (copiar.textContent = 'Copiar'), 1500); }
      catch { avisar('Não foi possível copiar; selecione o código e use Ctrl+C.', 'erro'); }
      return;
    }
    const secao = alvo.closest<HTMLElement>('.md-secao');
    if (secao?.dataset.mdSecao) {
      const i = Number(secao.dataset.mdSecao);
      if (recolhidos.has(i)) recolhidos.delete(i); else recolhidos.add(i);
      aplicarSecoes();
    }
  }
  function teclaPrevia(e: KeyboardEvent) {
    const secao = (e.target as HTMLElement).closest<HTMLElement>('.md-secao');
    if (secao && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); secao.click(); }
  }

  // Interagir: marcar uma caixa muda o texto; se não havia outras alterações, já salva (como no Tasks).
  async function mudouCaixa(e: Event) {
    const caixa = e.target as HTMLInputElement;
    if (caixa.type !== 'checkbox' || caixa.dataset.mdLinha === undefined || somenteLeitura) return;
    const limpo = !alterado;
    const novo = alternarCaixaMarkdown(texto, Number(caixa.dataset.mdLinha), caixa.checked);
    if (novo === null) { caixa.checked = !caixa.checked; return; }
    editor?.definir(novo);
    texto = novo;
    if (limpo) await salvar();
  }

  function trocarModo(m: Modo) {
    if (m === 'escrever' && modo === 'lado') m = 'lado';
    modo = m;
    if (!somenteLeitura && markdown) gravar('pugoticloud-editor-modo', m);
    if (m === 'escrever' || m === 'lado') tick().then(() => editor?.focar());
  }
  function alternarEscrita() {
    if (somenteLeitura) return;
    trocarModo(escrevendo ? (markdown ? 'interagir' : 'ler') : 'escrever');
  }

  async function salvar() {
    if (somenteLeitura || salvando || !alterado) return;
    salvando = true;
    const conteudo = texto;
    try {
      const r = await salvarTexto({ paiId: no.paiId!, nome: no.nome, texto: conteudo, versaoBase: no.versaoId });
      if (r.conflito) avisar(`O arquivo mudou em outro lugar. Sua versão foi salva como “${r.no.nome}” e continua aberta aqui.`, 'erro', 9000);
      else avisar('Salvo.');
      no = r.no;
      original = conteudo;
      recarregar();
    } catch (e) {
      avisarErro(e);
    } finally {
      salvando = false;
    }
  }

  async function fechar(): Promise<boolean> {
    if (alterado && !(await confirmar('Descartar alterações?', `“${no.nome}” tem alterações que ainda não foram salvas.`, 'Descartar', true))) return false;
    ui.editor = null;
    return true;
  }
  // Botão Voltar do navegador/mouse fecha o editor por aqui (com a mesma confirmação).
  aoFecharEditor(fechar);

  function tecla(e: KeyboardEvent) {
    if (avisos.dialogo) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === 's') { e.preventDefault(); void salvar(); }
    else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'v' && !escrevendo) { e.preventDefault(); alternarEscrita(); }
    else if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); void fechar(); }
  }
  const antesDeSair = (e: BeforeUnloadEvent) => { if (alterado) e.preventDefault(); };

  onDestroy(() => { aoFecharEditor(null); editor?.destruir(); editor = null; });

  const modos = $derived([
    ...(markdown ? [['interagir', 'Interagir', 'interagir'] as const] : []),
    ['ler', 'Ler', 'olho'] as const,
    ...(somenteLeitura ? [] : [['escrever', 'Escrever (Ctrl+Shift+V)', 'renomear'] as const]),
  ]);
</script>

<svelte:window onkeydown={tecla} onbeforeunload={antesDeSair} />

<div class="fundo-modal pugotitext-fundo">
  <div class="pugotitext" class:maximizado role="dialog" aria-modal="true" aria-label="Pugotitext: {no.nome}" data-editor-tema={tema} data-modo={modo}>
    <header class="pugotitext-barra">
      <Icone nome="texto" />
      <strong class="cresce cortar" title={no.nome}>{no.nome}{alterado ? ' •' : ''}</strong>
      {#if somenteLeitura}<span class="selo" title="Você só tem permissão de leitura"><Icone nome="cadeado" tam="p" /> leitura</span>{/if}
      <div class="pugotitext-modos" role="group" aria-label="Modo">
        {#each modos as [id, rotulo, icone] (id)}
          {@const ativo = id === 'escrever' ? escrevendo : modo === id}
          <button class="icone" aria-pressed={ativo} title={rotulo} aria-label={rotulo} onclick={() => trocarModo(id)}><Icone nome={icone} /></button>
        {/each}
      </div>
      {#if escrevendo}
        <button class="icone" aria-pressed={modo === 'lado'} title={modo === 'lado' ? 'Só o editor' : 'Lado a lado'} onclick={() => trocarModo(modo === 'lado' ? 'escrever' : 'lado')}><Icone nome="colunas" /></button>
      {/if}
      <button class="icone" title={maximizado ? 'Restaurar' : 'Maximizar'} onclick={() => (maximizado = !maximizado)}><Icone nome={maximizado ? 'restaurar-janela' : 'maximizar'} /></button>
      {#if !somenteLeitura}
        <button class="icone" title="Salvar (Ctrl+S)" aria-label="Salvar" disabled={!alterado || salvando} onclick={salvar}><Icone nome="salvar" /></button>
      {/if}
      <button class="icone" title="Fechar (Esc)" aria-label="Fechar" onclick={fechar}><Icone nome="fechar" /></button>
    </header>

    <div class="pugotitext-corpo">
      {#if carregando}
        <div class="carregando">Abrindo…</div>
      {:else if erro}
        <div class="vazio"><Icone nome="texto" tam="g" /><p class="erro-texto">{erro}</p></div>
      {/if}
      <div class="pugotitext-editor" class:oculto={carregando || !!erro || !escrevendo} bind:this={host}></div>
      {#if !carregando && !erro && (!escrevendo || modo === 'lado')}
        <div class="pugotitext-leitura">
          {#if markdown && progresso.total}
            <div class="md-progresso" class:completo={progresso.feitas === progresso.total} role="progressbar" aria-label="Caixas concluídas" aria-valuemin="0" aria-valuemax={progresso.total} aria-valuenow={progresso.feitas}>
              <span class="md-progresso-trilho"><i style:width="{(progresso.feitas / progresso.total) * 100}%"></i></span>
              <span>{progresso.feitas} de {progresso.total} concluída{progresso.total === 1 ? '' : 's'}</span>
            </div>
          {/if}
          {#if !texto.trim()}
            <p class="suave">{somenteLeitura ? 'Arquivo vazio.' : 'Arquivo vazio. Use Escrever para começar.'}</p>
          {:else if markdown}
            <!-- HTML gerado por markdown.ts: todo texto é escapado e só há tags fixas (ver docs/web.md). -->
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="markdown-corpo" bind:this={previa} onclick={cliquePrevia} onkeydown={teclaPrevia} onchange={mudouCaixa}>{@html html}</div>
          {:else}
            <!-- realcarCodigo do Pugoti Editor: código escapado em <span class="tok-*">. -->
            <pre class="pugotitext-codigo"><code>{@html html}</code></pre>
          {/if}
        </div>
      {/if}
    </div>

    <footer class="pugotitext-status">
      <span>{cursor}</span>
      <span>{texto.length.toLocaleString('pt-BR')} caracteres · {bytes(tamanho)}</span>
      {#if modulo && !somenteLeitura}
        <select bind:value={linguagem} aria-label="Linguagem">
          {#each modulo.LINGUAGENS as l (l.id)}<option value={l.id}>{l.nome}</option>{/each}
        </select>
      {:else if modulo}
        <span>{modulo.LINGUAGENS.find((l) => l.id === linguagem)?.nome ?? linguagem}</span>
      {/if}
      <details class="pugotitext-ajustes">
        <summary title="Ajustes do editor" aria-label="Ajustes do editor"><Icone nome="configuracoes" tam="p" /></summary>
        <div class="pugotitext-ajustes-painel">
          <label class="campo">Tema
            <select bind:value={tema}>{#each TEMAS as [id, nome] (id)}<option value={id}>{nome}</option>{/each}</select>
          </label>
          <label class="marca"><input type="checkbox" bind:checked={sugestoes} /> Sugestões</label>
          <label class="marca"><input type="checkbox" bind:checked={modelos} /> Modelos de código</label>
          <label class="marca" title="Expande abreviações em HTML e CSS com Tab"><input type="checkbox" bind:checked={emmet} /> Emmet (HTML/CSS)</label>
          <label class="marca"><input type="checkbox" bind:checked={corretor} /> Corretor ortográfico</label>
          <dl class="pugotitext-atalhos"><dt>Ctrl+S</dt><dd>Salvar</dd><dt>Ctrl+B / I</dt><dd>Negrito / itálico</dd><dt>Ctrl+E</dt><dd>Código</dd><dt>Ctrl+K</dt><dd>Link</dd><dt>Ctrl+Shift+V</dt><dd>Escrever / Interagir</dd><dt>Esc</dt><dd>Fechar</dd></dl>
        </div>
      </details>
      <span>UTF-8</span>
      {#if salvando}<span>Salvando…</span>{/if}
    </footer>
  </div>
</div>
