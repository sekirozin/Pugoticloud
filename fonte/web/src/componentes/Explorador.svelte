<script lang="ts">
  import { untrack } from 'svelte';
  import { Api, ErroApi, type No, type NoDetalhe } from '../api.ts';
  import { app, navegar } from '../estado.svelte.ts';
  import { urlRota } from '../rotas.ts';
  import { avisarErro, mensagemErro } from '../avisos.svelte.ts';
  import { enviar, deArrastar, deInput } from '../envios.svelte.ts';
  import { abrirArquivo, baixar, menuNovo, colar, copiar, excluir, menuItem, moverPara, novaPasta, recortar, renomear } from '../acoes.ts';
  import { plural } from '../formato.ts';
  import { alternarVisao, menuDoBotao, ui, TIPO_IDS } from '../ui.svelte.ts';
  import { avisos } from '../avisos.svelte.ts';
  import ListaItens from './ListaItens.svelte';
  import Icone from '../Icone.svelte';
  import { buscarPasta, dicaCaminho, gravarPasta, lerDica, lerPasta, preCarregar } from '../pastas-cache.ts';

  let { id }: { id: string } = $props();


  // Pasta já vista aparece na hora (cache) e é revalidada em silêncio logo abaixo.
  const doCache = untrack(() => lerPasta(id));
  let det = $state<NoDetalhe | null>(doCache?.det ?? null);
  let itens = $state<No[]>(doCache?.itens ?? []);
  let proximo = $state<string | null>(doCache?.proximo ?? null);
  let carregando = $state(!doCache);
  let maisCarregando = $state(false);
  let erro = $state<string | null>(null);
  let sel = $state<string[]>([]);
  let arrastando = $state(0);
  let alvoTrilha = $state<string | null>(null);
  let inputPasta = $state<HTMLInputElement | null>(null);
  let inputArquivos = $state<HTMLInputElement | null>(null);

  const escrita = $derived(det !== null && det.permissao !== 'leitura');
  const dono = $derived(det?.permissao === 'dono');
  const selecionados = $derived(itens.filter((i) => sel.includes(i.id)));
  const caminho = $derived(det?.caminho ?? untrack(() => lerDica(id)) ?? []);

  // Tira da seleção o que sumiu da pasta (excluído, movido…). Fica aqui, e não só na lista,
  // porque a lista sai da tela quando a pasta esvazia.
  $effect(() => {
    const ids = new Set(itens.map((i) => i.id));
    if (sel.some((s) => !ids.has(s))) sel = sel.filter((s) => ids.has(s));
  });

  async function carregar(silencioso = false) {
    if (!silencioso) carregando = true;
    try {
      const limite = Math.min(Math.max(itens.length, 200), 1000);
      const p = await buscarPasta(id, silencioso && itens.length > 200 ? limite : undefined);
      det = p.det;
      itens = p.itens;
      proximo = p.proximo;
      erro = null;
    } catch (e) {
      if (silencioso && !(e instanceof ErroApi && e.status === 404)) return;
      erro = e instanceof ErroApi && e.status === 404 ? 'Esta pasta não existe mais ou foi para a lixeira.' : mensagemErro(e);
    } finally {
      carregando = false;
    }
  }

  // Mantém o cache igual ao que está na tela (carregar mais, mudanças locais, recargas).
  $effect(() => {
    if (det && !carregando && !erro) gravarPasta(id, { det, itens, proximo });
  });

  async function carregarMais() {
    if (!proximo || maisCarregando) return;
    maisCarregando = true;
    try {
      const p = await Api.itens(id, proximo);
      const vistos = new Set(itens.map((i) => i.id));
      itens = [...itens, ...p.itens.filter((i) => !vistos.has(i.id))];
      proximo = p.proximo;
    } catch (e) { avisarErro(e); } finally { maisCarregando = false; }
  }

  // Primeira carga e recarga silenciosa quando uma mudança do servidor toca esta pasta (item dentro dela,
  // a própria pasta, item que estava listado e saiu, ou exclusão definitiva sem dados do nó).
  let primeira = true;
  $effect(() => {
    void app.versao;
    untrack(() => {
      const ms = app.ultimas;
      const toca = !ms || ms.some((m) => !m.no || m.id === id || m.no.paiId === id || itens.some((i) => i.id === m.id));
      if (primeira || toca) void carregar(!primeira || !!doCache);
      primeira = false;
    });
  });

  $effect(() => {
    const n = det?.no.id === app.eu?.raizId ? 'Meus arquivos' : det?.no.nome;
    document.title = n ? `${n} – Pugoticloud` : 'Pugoticloud';
  });

  function abrir(no: No) {
    if (no.tipo === 'pasta') {
      dicaCaminho(no.id, [...caminho, { id: no.id, nome: no.nome }]);
      navegar({ tela: 'pasta', id: no.id });
    }
    else abrirArquivo(itens, no, escrita);
  }
  const menu = (no: No) => menuItem(no, itens, { escrita, dono, origem: id, grupo: selecionados });
  const nomeCaminho = (c: { id: string; nome: string }) => (c.id === app.eu?.raizId ? 'Meus arquivos' : c.nome);

  function baixarSelecao() {
    for (const n of selecionados) if (n.tipo === 'arquivo') baixar(n);
  }

  // ---------- arrastar arquivos do computador ----------
  const temArquivos = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  function entrou(e: DragEvent) { if (escrita && temArquivos(e)) { e.preventDefault(); arrastando++; } }
  function saiu(e: DragEvent) { if (escrita && temArquivos(e)) arrastando = Math.max(0, arrastando - 1); }
  function sobre(e: DragEvent) {
    if (!escrita || !temArquivos(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
  }
  async function soltou(e: DragEvent) {
    arrastando = 0;
    if (!escrita || !temArquivos(e)) return;
    e.preventDefault();
    try { enviar(id, await deArrastar(e.dataTransfer!)); } catch (err) { avisarErro(err); }
  }
  async function soltarArquivos(destino: No, dt: DataTransfer) {
    arrastando = 0;
    try { enviar(destino.id, await deArrastar(dt)); } catch (err) { avisarErro(err); }
  }

  // Soltar itens arrastados na trilha move para a pasta-mãe correspondente.
  function sobreTrilha(e: DragEvent, cid: string) {
    if (!escrita || cid === id || !e.dataTransfer?.types.includes(TIPO_IDS)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    alvoTrilha = cid;
  }
  function soltouTrilha(e: DragEvent, cid: string) {
    alvoTrilha = null;
    const ids = e.dataTransfer?.getData(TIPO_IDS);
    if (!ids || cid === id) return;
    e.preventDefault();
    void moverPara(JSON.parse(ids) as string[], cid);
  }

  function escolheuArquivos() {
    const lista = deInput(inputArquivos?.files ?? null);
    if (lista.length) enviar(id, lista);
    if (inputArquivos) inputArquivos.value = '';
  }
  function escolheuPasta() {
    const lista = deInput(inputPasta?.files ?? null);
    if (lista.length) enviar(id, lista);
    if (inputPasta) inputPasta.value = '';
  }

  // ---------- atalhos de teclado ----------
  function tecla(e: KeyboardEvent) {
    if (e.defaultPrevented || avisos.dialogo || ui.menu || ui.previa || ui.mover || ui.detalhes || ui.editor || ui.escritorio) return;
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable]')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (ctrl && k === 'a') { e.preventDefault(); sel = itens.map((i) => i.id); }
    else if (ctrl && k === 'c' && dono && selecionados.length) { e.preventDefault(); copiar(selecionados, id); }
    else if (ctrl && k === 'x' && dono && selecionados.length) { e.preventDefault(); recortar(selecionados, id); }
    else if (ctrl && k === 'v' && escrita && ui.transferencia) { e.preventDefault(); void colar(id); }
    else if (e.key === 'Escape' && sel.length) sel = [];
    else if (e.key === 'Delete' && escrita && selecionados.length) { e.preventDefault(); void excluir(selecionados); }
    else if (e.key === 'F2' && escrita && selecionados.length === 1) { e.preventDefault(); void renomear(selecionados[0]); }
    else if ((e.altKey && e.key === 'ArrowUp') || (e.key === 'Backspace' && !ctrl && !e.altKey)) {
      // Sobe para a pasta de cima, como nos exploradores de arquivos.
      const pai = caminho.length > 1 ? caminho[caminho.length - 2] : null;
      if (pai) { e.preventDefault(); navegar({ tela: 'pasta', id: pai.id === app.eu?.raizId ? null : pai.id }); }
    }
  }
</script>

<svelte:window onkeydown={tecla} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section class="tela" ondragenter={entrou} ondragleave={saiu} ondragover={sobre} ondrop={soltou}>
  <div class="cabecalho">
    <nav class="trilha" aria-label="Caminho">
      {#each caminho as c, i (c.id)}
        {#if i > 0}<span class="sep" aria-hidden="true">›</span>{/if}
        {#if i === caminho.length - 1}
          <span class="ultimo" aria-current="page">{nomeCaminho(c)}</span>
        {:else}
          <a href={urlRota({ tela: 'pasta', id: c.id === app.eu?.raizId ? null : c.id })} class:alvo={alvoTrilha === c.id}
            ondragover={(e) => sobreTrilha(e, c.id)} ondragleave={() => (alvoTrilha = null)} ondrop={(e) => soltouTrilha(e, c.id)}>{nomeCaminho(c)}</a>
        {/if}
      {/each}
      {#if det && det.permissao !== 'dono'}<span class="selo">{det.permissao === 'leitura' ? 'somente leitura' : 'compartilhada'}</span>{/if}
    </nav>
    {#if sel.length}
      <div class="acoes barra-selecao" role="toolbar" aria-label="Ações da seleção">
        <strong>{plural(sel.length, 'selecionado', 'selecionados')}</strong>
        {#if selecionados.some((n) => n.tipo === 'arquivo')}
          <button onclick={baixarSelecao}><Icone nome="baixar" tam="p" /> Baixar</button>
        {/if}
        {#if escrita}
          {#if selecionados.length === 1}
            <button onclick={() => renomear(selecionados[0])}><Icone nome="renomear" tam="p" /> Renomear</button>
          {/if}
          <button onclick={() => (ui.mover = { ids: [...sel], origem: id })}><Icone nome="mover" tam="p" /> Mover</button>
          <button class="perigo" onclick={() => excluir(selecionados)}><Icone nome="lixeira" tam="p" /> Excluir</button>
        {/if}
        <button class="icone" title="Limpar seleção (Esc)" onclick={() => (sel = [])}><Icone nome="fechar" /></button>
      </div>
    {:else if det}
      <div class="acoes">
        {#if escrita && ui.transferencia}
          <button onclick={() => colar(id)} title="Colar aqui (Ctrl+V)"><Icone nome="colar" tam="p" /> Colar {ui.transferencia.ids.length > 1 ? `(${ui.transferencia.ids.length})` : ''}</button>
        {/if}
        {#if escrita}
          <button onclick={() => novaPasta(id)}><Icone nome="nova-pasta" tam="p" /> Nova pasta</button>
          <button onclick={(e) => menuDoBotao(e, menuNovo(id, () => itens.map((i) => i.nome)))} title="Novo documento, planilha ou arquivo de texto" aria-haspopup="menu"><Icone nome="novo-arquivo" tam="p" /> Novo</button>
          <button class="primario" onclick={() => inputArquivos?.click()}><Icone nome="enviar" tam="p" /> Enviar</button>
          <button class="so-desktop" onclick={() => inputPasta?.click()} title="Enviar uma pasta inteira">Pasta</button>
        {/if}
        <button class="icone" title={ui.visao === 'lista' ? 'Ver em grade' : 'Ver em lista'} onclick={alternarVisao}>
          <Icone nome={ui.visao === 'lista' ? 'grade' : 'lista'} />
        </button>
      </div>
    {/if}
  </div>
  <input bind:this={inputArquivos} class="oculto" type="file" multiple onchange={escolheuArquivos} />
  <input bind:this={inputPasta} class="oculto" type="file" webkitdirectory multiple onchange={escolheuPasta} />

  {#if carregando && !det}
    <div class="carregando">Carregando…</div>
  {:else if erro}
    <div class="vazio">
      <Icone nome="pasta" tam="g" />
      <p class="erro-texto">{erro}</p>
      <a class="botao" href="/">Ir para Meus arquivos</a>
    </div>
  {:else if !itens.length}
    <div class="vazio">
      <Icone nome="nuvem" tam="g" />
      <p>Esta pasta está vazia.</p>
      {#if escrita}<p class="pequeno">Arraste arquivos para cá ou use “Enviar”.</p>{/if}
    </div>
  {:else}
    <ListaItens {itens} bind:sel {abrir} {menu} arrastavel={escrita}
      soltarEm={escrita ? (d, ids) => moverPara(ids, d.id) : undefined}
      soltarArquivos={escrita ? soltarArquivos : undefined} />
    {#if proximo}
      <button class="mais-itens" disabled={maisCarregando} onclick={carregarMais}>{maisCarregando ? 'Carregando…' : 'Carregar mais'}</button>
    {/if}
  {/if}

  {#if arrastando > 0}<div class="soltar">Solte para enviar para esta pasta</div>{/if}
</section>
