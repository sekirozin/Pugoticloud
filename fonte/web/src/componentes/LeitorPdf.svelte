<script lang="ts">
  // Leitor de PDF no estilo do leitor do Pugotiread (pdf.js 5.4.624): páginas desenhadas sob demanda
  // enquanto se rola, limite de canvases e de pixels por canvas, camada de texto (selecionar/copiar),
  // zoom, ir para página, busca no texto com destaque e sumário. O PDF é lido por partes (Range) direto
  // da nuvem; nada é salvo em outro lugar.
  import { onDestroy, tick } from 'svelte';
  import * as pdfjs from 'pdfjs-dist';
  import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
  import { urlConteudo, type No } from '../api.ts';
  import { normalizarBusca } from '../documentos.ts';
  import Icone from '../Icone.svelte';

  let { no }: { no: No } = $props();

  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const MAX_CANVASES = 14;
  const MAX_PIXELS = 16_000_000;
  const SIMULTANEAS = 2;
  const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];

  type Pdf = pdfjs.PDFDocumentProxy;
  type ItemSumario = { title: string; dest: string | unknown[] | null; items: ItemSumario[] };

  let doc: Pdf | null = null;
  let total = $state(0);
  let pagina = $state(1);
  let campoPagina = $state('1');
  let proporcao = $state('1 / 1.414');
  let zoom = $state(1);
  let erro = $state<string | null>(null);
  let carregando = $state(true);
  let sumario = $state<ItemSumario[]>([]);
  let mostrarSumario = $state(false);
  let termo = $state('');
  let resultados = $state<number[]>([]);
  let iResultado = $state(-1);
  let buscando = $state(false);
  let buscaFeita = $state('');

  let area = $state<HTMLDivElement | null>(null);
  let largura = $state(0);
  let campoBusca = $state<HTMLInputElement | null>(null);

  // página → { largura desenhada, camada de texto }
  const desenhadas = new Map<number, { largura: number; texto: HTMLElement[] }>();
  const usoCanvas = new Map<number, number>();
  const fila: number[] = [];
  const emAndamento = new Set<number>();
  const textoPaginas = new Map<number, string>();
  let revisao = 0;
  let encerrado = false;
  let proximas = new Set<number>();
  let observadorPerto: IntersectionObserver | null = null;
  let observadorVisivel: IntersectionObserver | null = null;
  const visiveis = new Map<number, number>();

  const larguraPagina = $derived(Math.max(200, Math.min(largura - 32, 1000) * zoom));

  // ---------- abrir ----------
  (async () => {
    try {
      const tarefa = pdfjs.getDocument({ url: urlConteudo(no.id), rangeChunkSize: 65_536, isEvalSupported: false, withCredentials: false });
      const d = await tarefa.promise;
      if (encerrado) { await d.destroy(); return; }
      doc = d;
      const p1 = await d.getPage(1);
      const v = p1.getViewport({ scale: 1 });
      proporcao = `${v.width} / ${v.height}`;
      total = d.numPages;
      carregando = false;
      d.getOutline().then((s) => { sumario = (s ?? []) as ItemSumario[]; }).catch(() => {});
      await tick();
      observar();
    } catch (e) {
      erro = (e as { name?: string })?.name === 'PasswordException'
        ? 'Este PDF é protegido por senha e o leitor ainda não abre PDFs com senha. Baixe o arquivo para abrir.'
        : `Não foi possível abrir este PDF. ${e instanceof Error ? e.message : ''}`;
      carregando = false;
    }
  })();

  function observar() {
    if (!area) return;
    observadorPerto = new IntersectionObserver((entradas) => {
      for (const e of entradas) {
        const n = Number((e.target as HTMLElement).dataset.pagina);
        if (e.isIntersecting) { proximas.add(n); agendar(n); } else proximas.delete(n);
      }
    }, { root: area, rootMargin: '150% 0px' });
    observadorVisivel = new IntersectionObserver((entradas) => {
      for (const e of entradas) visiveis.set(Number((e.target as HTMLElement).dataset.pagina), e.intersectionRatio);
      let melhor = pagina, maior = 0;
      for (const [n, r] of visiveis) if (r > maior) { maior = r; melhor = n; }
      if (maior > 0 && melhor !== pagina) { pagina = melhor; campoPagina = String(melhor); }
    }, { root: area, threshold: [0, 0.25, 0.5, 0.75, 1] });
    for (const el of area.querySelectorAll<HTMLElement>('[data-pagina]')) { observadorPerto.observe(el); observadorVisivel.observe(el); }
  }

  // ---------- desenhar ----------
  function agendar(n: number, prioridade = false) {
    if (emAndamento.has(n) || fila.includes(n)) return;
    if (prioridade) fila.unshift(n); else fila.push(n);
    processar();
  }
  function processar() {
    while (emAndamento.size < SIMULTANEAS && fila.length) {
      const n = fila.shift()!;
      if (!proximas.has(n) && n !== pagina) continue;
      emAndamento.add(n);
      desenhar(n).catch((e) => { if ((e as { name?: string })?.name !== 'RenderingCancelledException') console.warn('PDF: página', n, e); })
        .finally(() => { emAndamento.delete(n); processar(); });
    }
  }

  async function desenhar(n: number) {
    const el = area?.querySelector<HTMLElement>(`[data-pagina="${n}"]`);
    if (!doc || !el) return;
    const alvo = Math.round(el.clientWidth);
    if (desenhadas.get(n)?.largura === alvo) { usoCanvas.set(n, performance.now()); return; }
    const rev = revisao;
    const pg = await doc.getPage(n);
    const base = pg.getViewport({ scale: 1 });
    el.style.aspectRatio = `${base.width} / ${base.height}`;
    const viewport = pg.getViewport({ scale: alvo / base.width });
    const dpr = window.devicePixelRatio || 1;
    const densidade = Math.min(dpr, Math.sqrt(MAX_PIXELS / (viewport.width * viewport.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * densidade);
    canvas.height = Math.floor(viewport.height * densidade);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    await pg.render({ canvas, canvasContext: ctx, viewport, transform: densidade !== 1 ? [densidade, 0, 0, densidade, 0, 0] : undefined }).promise;
    if (encerrado || rev !== revisao || !el.isConnected) return;
    const camada = document.createElement('div');
    camada.className = 'textLayer';
    camada.style.setProperty('--total-scale-factor', String(viewport.scale));
    el.replaceChildren(canvas, camada);
    const registro = { largura: alvo, texto: [] as HTMLElement[] };
    desenhadas.set(n, registro);
    usoCanvas.set(n, performance.now());
    limitarCanvases();
    try {
      const tl = new pdfjs.TextLayer({ textContentSource: await pg.getTextContent(), container: camada, viewport });
      await tl.render();
      registro.texto = tl.textDivs as HTMLElement[];
      destacar(n);
    } catch { /* sem camada de texto: a página continua visível */ }
  }

  function limitarCanvases() {
    if (desenhadas.size <= MAX_CANVASES) return;
    const longe = [...desenhadas.keys()].filter((n) => !proximas.has(n) && n !== pagina)
      .sort((a, b) => (usoCanvas.get(a) ?? 0) - (usoCanvas.get(b) ?? 0));
    for (const n of longe.slice(0, desenhadas.size - MAX_CANVASES)) {
      area?.querySelector(`[data-pagina="${n}"]`)?.replaceChildren();
      desenhadas.delete(n);
      usoCanvas.delete(n);
    }
  }

  // Zoom ou largura da janela mudou: redesenha o que está perto, mantendo a página atual no lugar.
  let ultimaLargura = 0;
  $effect(() => {
    const l = larguraPagina;
    if (!total || l === ultimaLargura) return;
    const primeira = ultimaLargura === 0;
    ultimaLargura = l;
    if (primeira) return;
    const atual = pagina;
    revisao++;
    tick().then(() => {
      irPara(atual, false);
      for (const n of proximas) agendar(n, n === atual);
    });
  });

  // ---------- navegação ----------
  function irPara(n: number, suave = true) {
    const alvo = Math.min(Math.max(1, Math.round(n) || 1), total || 1);
    const el = area?.querySelector<HTMLElement>(`[data-pagina="${alvo}"]`);
    if (!el || !area) return;
    area.scrollTo({ top: el.offsetTop - 12, behavior: suave ? 'smooth' : 'instant' });
    pagina = alvo;
    campoPagina = String(alvo);
    agendar(alvo, true);
  }
  function mudarZoom(passo: number) {
    const i = ZOOMS.findIndex((z) => z >= zoom - 0.001);
    zoom = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (i < 0 ? ZOOMS.length - 1 : i) + passo))];
  }
  async function irParaDestino(dest: ItemSumario['dest']) {
    if (!doc || !dest) return;
    try {
      const explicito = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      const ref = explicito?.[0];
      const indice = typeof ref === 'number' ? ref : ref ? await doc.getPageIndex(ref as Parameters<Pdf['getPageIndex']>[0]) : null;
      if (indice !== null) irPara(indice + 1);
    } catch { /* destino quebrado no PDF */ }
  }

  // ---------- busca ----------
  async function buscar(e?: Event) {
    e?.preventDefault();
    const q = normalizarBusca(termo.trim());
    if (!doc || !q) { resultados = []; iResultado = -1; buscaFeita = ''; limparDestaques(); return; }
    if (q === buscaFeita && resultados.length) { proximoResultado(1); return; }
    buscando = true;
    buscaFeita = q;
    const achados: number[] = [];
    for (let n = 1; n <= total; n++) {
      if (encerrado || buscaFeita !== q) return;
      let t = textoPaginas.get(n);
      if (t === undefined) {
        const conteudo = await (await doc.getPage(n)).getTextContent();
        t = normalizarBusca(conteudo.items.map((i) => ('str' in i ? i.str : '')).join(' '));
        textoPaginas.set(n, t);
      }
      if (t.includes(q)) achados.push(n);
    }
    buscando = false;
    resultados = achados;
    iResultado = achados.length ? 0 : -1;
    for (const n of desenhadas.keys()) destacar(n);
    if (achados.length) irPara(achados.find((n) => n >= pagina) ?? achados[0]);
  }
  function proximoResultado(d: 1 | -1) {
    if (!resultados.length) return;
    iResultado = (iResultado + d + resultados.length) % resultados.length;
    irPara(resultados[iResultado]);
  }
  function destacar(n: number) {
    const reg = desenhadas.get(n);
    if (!reg) return;
    for (const div of reg.texto) div.classList.toggle('pdf-destaque', !!buscaFeita && normalizarBusca(div.textContent ?? '').includes(buscaFeita));
  }
  function limparDestaques() { for (const n of desenhadas.keys()) destacar(n); }

  // ---------- teclado ----------
  function tecla(e: KeyboardEvent) {
    const ctrl = e.ctrlKey || e.metaKey;
    const emCampo = (e.target as HTMLElement).closest?.('input, textarea, select');
    if (ctrl && e.key.toLowerCase() === 'f') { e.preventDefault(); campoBusca?.focus(); campoBusca?.select(); }
    else if (ctrl && (e.key === '+' || e.key === '=')) { e.preventDefault(); mudarZoom(1); }
    else if (ctrl && e.key === '-') { e.preventDefault(); mudarZoom(-1); }
    else if (ctrl && e.key === '0') { e.preventDefault(); zoom = 1; }
    else if (e.key === 'Escape' && emCampo) { e.preventDefault(); (emCampo as HTMLElement).blur(); }
    else if (!emCampo && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !ctrl) { e.preventDefault(); irPara(pagina + (e.key === 'ArrowRight' ? 1 : -1)); }
  }
  function rodaMouse(e: WheelEvent) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    mudarZoom(e.deltaY < 0 ? 1 : -1);
  }

  onDestroy(() => {
    encerrado = true;
    observadorPerto?.disconnect();
    observadorVisivel?.disconnect();
    void doc?.destroy();
  });
</script>

<svelte:window onkeydown={tecla} />

<div class="leitor-pdf">
  <div class="pdf-barra" role="toolbar" aria-label="Controles do PDF">
    {#if sumario.length}
      <button class="icone" aria-pressed={mostrarSumario} title="Sumário" onclick={() => (mostrarSumario = !mostrarSumario)}><Icone nome="lista" /></button>
    {/if}
    <button class="icone" title="Página anterior (←)" disabled={pagina <= 1} onclick={() => irPara(pagina - 1)}><Icone nome="esq" /></button>
    <form class="pdf-pagina" onsubmit={(e) => { e.preventDefault(); irPara(Number(campoPagina)); }}>
      <input aria-label="Página" inputmode="numeric" bind:value={campoPagina} /> <span class="suave">/ {total || '–'}</span>
    </form>
    <button class="icone" title="Próxima página (→)" disabled={pagina >= total} onclick={() => irPara(pagina + 1)}><Icone nome="dir" /></button>
    <span class="pdf-sep"></span>
    <button class="icone" title="Diminuir (Ctrl −)" onclick={() => mudarZoom(-1)}>−</button>
    <button class="texto pdf-zoom" title="Ajustar à largura (Ctrl 0)" onclick={() => (zoom = 1)}>{Math.round(zoom * 100)}%</button>
    <button class="icone" title="Aumentar (Ctrl +)" onclick={() => mudarZoom(1)}>+</button>
    <span class="pdf-sep"></span>
    <form class="pdf-busca" role="search" onsubmit={buscar}>
      <Icone nome="busca" tam="p" />
      <input bind:this={campoBusca} bind:value={termo} placeholder="Buscar no PDF (Ctrl+F)" aria-label="Buscar no PDF" />
      {#if buscando}<span class="suave pequeno">buscando…</span>
      {:else if buscaFeita}<span class="suave pequeno">{resultados.length ? `${iResultado + 1}/${resultados.length} pág.` : 'nada'}</span>{/if}
      <button type="button" class="icone" title="Resultado anterior" disabled={!resultados.length} onclick={() => proximoResultado(-1)}><Icone nome="esq" tam="p" /></button>
      <button type="button" class="icone" title="Próximo resultado (Enter)" disabled={!resultados.length} onclick={() => proximoResultado(1)}><Icone nome="dir" tam="p" /></button>
    </form>
  </div>
  <div class="pdf-corpo">
    {#if mostrarSumario && sumario.length}
      <nav class="pdf-sumario" aria-label="Sumário do PDF">
        {#snippet itens(lista: ItemSumario[])}
          <ul>{#each lista as it, i (i)}<li><button class="texto" onclick={() => irParaDestino(it.dest)}>{it.title}</button>{#if it.items?.length}{@render itens(it.items)}{/if}</li>{/each}</ul>
        {/snippet}
        {@render itens(sumario)}
      </nav>
    {/if}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="pdf-area" bind:this={area} bind:clientWidth={largura} onwheel={rodaMouse}>
      {#if carregando}
        <div class="carregando">Abrindo PDF…</div>
      {:else if erro}
        <div class="vazio"><Icone nome="pdf" tam="g" /><p class="erro-texto">{erro}</p></div>
      {:else}
        {#each { length: total } as _, i (i)}
          <article class="pdf-pagina-folha" data-pagina={i + 1} style:width="{larguraPagina}px" style:aspect-ratio={proporcao} aria-label="Página {i + 1}"></article>
        {/each}
      {/if}
    </div>
  </div>
</div>
