<script lang="ts">
  import { type Snippet } from 'svelte';
  import { type No } from '../api.ts';
  import { bytes, data, genero } from '../formato.ts';
  import { abrirMenu, menuDoBotao, type ItemMenu } from '../ui.svelte.ts';
  import Icone from '../Icone.svelte';

  const TIPO_IDS = 'application/x-pugoti-ids';

  let {
    itens,
    sel = $bindable([]),
    abrir,
    menu,
    extra,
    rotuloData = 'Modificado',
    dataDe = (n: No) => n.modificadoEm,
    arrastavel = false,
    soltarEm,
    soltarArquivos,
  }: {
    itens: No[];
    sel?: string[];
    abrir: (no: No) => void;
    menu?: (no: No) => ItemMenu[];
    extra?: Snippet<[No]>;
    rotuloData?: string;
    dataDe?: (n: No) => number;
    /** permite arrastar itens para mover */
    arrastavel?: boolean;
    /** soltou itens desta lista em uma pasta da lista */
    soltarEm?: (destino: No, ids: string[]) => void;
    /** soltou arquivos do computador em uma pasta da lista */
    soltarArquivos?: (destino: No, dt: DataTransfer) => void;
  } = $props();

  type Campo = 'nome' | 'tamanho' | 'data';
  let ordem = $state<{ campo: Campo; desc: boolean }>({ campo: 'nome', desc: false });
  let ancora = $state<string | null>(null);
  let alvo = $state<string | null>(null);

  const cmpNome = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' }).compare;
  const ordenados = $derived.by(() => {
    const { campo, desc } = ordem;
    const f = (a: No, b: No) =>
      campo === 'tamanho' ? a.tamanho - b.tamanho : campo === 'data' ? dataDe(a) - dataDe(b) : cmpNome(a.nome, b.nome);
    // Pastas sempre antes dos arquivos.
    return [...itens].sort((a, b) => (a.tipo !== b.tipo ? (a.tipo === 'pasta' ? -1 : 1) : (desc ? -f(a, b) : f(a, b))));
  });
  const selSet = $derived(new Set(sel));
  const todos = $derived(itens.length > 0 && sel.length === itens.length);

  // Descarta da seleção o que sumiu da lista (excluído, movido…).
  $effect(() => {
    const ids = new Set(itens.map((i) => i.id));
    if (sel.some((id) => !ids.has(id))) sel = sel.filter((id) => ids.has(id));
  });

  function ordenar(c: Campo) {
    ordem = ordem.campo === c ? { campo: c, desc: !ordem.desc } : { campo: c, desc: c !== 'nome' };
  }
  const seta = (c: Campo) => (ordem.campo === c ? (ordem.desc ? ' ↓' : ' ↑') : '');

  const toque = () => matchMedia('(pointer: coarse)').matches;

  function clicar(e: MouseEvent, no: No) {
    if (e.shiftKey && ancora) {
      const ids = ordenados.map((i) => i.id);
      const [a, b] = [ids.indexOf(ancora), ids.indexOf(no.id)].sort((x, y) => x - y);
      if (a >= 0) { sel = ids.slice(a, b + 1); return; }
    }
    if (e.ctrlKey || e.metaKey) { alternar(no); return; }
    if (toque() && !sel.length) { abrir(no); return; }
    if (toque()) { alternar(no); return; }
    sel = [no.id];
    ancora = no.id;
  }
  function alternar(no: No) {
    sel = selSet.has(no.id) ? sel.filter((i) => i !== no.id) : [...sel, no.id];
    ancora = no.id;
  }
  function tecla(e: KeyboardEvent, no: No) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') { e.preventDefault(); abrir(no); }
    else if (e.key === ' ') { e.preventDefault(); alternar(no); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const prox = (e.currentTarget as HTMLElement)[e.key === 'ArrowDown' ? 'nextElementSibling' : 'previousElementSibling'];
      if (prox instanceof HTMLElement && prox.classList.contains('item')) prox.focus();
    } else if (e.key === 'ContextMenu' && menu) {
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      abrirMenu({ x: r.left + 40, y: r.bottom }, menu(no));
    }
  }
  function contexto(e: MouseEvent, no: No) {
    if (!menu) return;
    e.preventDefault();
    if (!selSet.has(no.id)) { sel = [no.id]; ancora = no.id; }
    abrirMenu(e, menu(no));
  }

  // ---------- arrastar para mover ----------
  function inicioArraste(e: DragEvent, no: No) {
    if (!arrastavel || !e.dataTransfer) return;
    const ids = selSet.has(no.id) ? sel : [no.id];
    if (!selSet.has(no.id)) sel = [no.id];
    e.dataTransfer.setData(TIPO_IDS, JSON.stringify(ids));
    e.dataTransfer.effectAllowed = 'move';
  }
  function aceita(e: DragEvent, no: No) {
    if (no.tipo !== 'pasta' || !e.dataTransfer) return false;
    const t = e.dataTransfer.types;
    if (t.includes(TIPO_IDS)) return !!soltarEm && !selSet.has(no.id);
    return t.includes('Files') && !!soltarArquivos;
  }
  function sobre(e: DragEvent, no: No) {
    if (!aceita(e, no)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = e.dataTransfer!.types.includes(TIPO_IDS) ? 'move' : 'copy';
    alvo = no.id;
  }
  function soltar(e: DragEvent, no: No) {
    alvo = null;
    if (!aceita(e, no)) return;
    e.preventDefault();
    e.stopPropagation();
    const dt = e.dataTransfer!;
    const ids = dt.getData(TIPO_IDS);
    if (ids) soltarEm?.(no, JSON.parse(ids) as string[]);
    else soltarArquivos?.(no, dt);
  }
</script>

<div class="lista" role="listbox" aria-multiselectable="true" aria-label="Itens">
  <div class="cab">
    <input type="checkbox" aria-label="Selecionar tudo" checked={todos} indeterminate={sel.length > 0 && !todos}
      onchange={() => (sel = todos ? [] : itens.map((i) => i.id))} />
    <button class="texto" onclick={() => ordenar('nome')}>Nome{seta('nome')}</button>
    <button class="texto col-tam" onclick={() => ordenar('tamanho')}>Tamanho{seta('tamanho')}</button>
    <button class="texto col-data" onclick={() => ordenar('data')}>{rotuloData}{seta('data')}</button>
    <span></span>
  </div>
  {#each ordenados as no (no.id)}
    {@const g = genero(no)}
    <div
      class="item"
      class:sel={selSet.has(no.id)}
      class:alvo={alvo === no.id}
      role="option"
      aria-selected={selSet.has(no.id)}
      tabindex="0"
      draggable={arrastavel}
      onclick={(e) => clicar(e, no)}
      ondblclick={() => abrir(no)}
      onkeydown={(e) => tecla(e, no)}
      oncontextmenu={(e) => contexto(e, no)}
      ondragstart={(e) => inicioArraste(e, no)}
      ondragover={(e) => sobre(e, no)}
      ondragleave={() => { if (alvo === no.id) alvo = null; }}
      ondrop={(e) => soltar(e, no)}
    >
      <input type="checkbox" aria-label="Selecionar {no.nome}" checked={selSet.has(no.id)}
        onclick={(e) => e.stopPropagation()} onchange={() => alternar(no)} />
      <span class="nome">
        <Icone nome={g} classe={g === 'pasta' ? 'pasta' : ''} />
        <span class="coluna cresce">
          <span class="cortar" title={no.nome}>{no.nome}</span>
          {#if extra}<span class="extra cortar">{@render extra(no)}</span>{/if}
        </span>
      </span>
      <span class="col-tam">{no.tipo === 'pasta' ? '—' : bytes(no.tamanho)}</span>
      <span class="col-data">{data(dataDe(no))}</span>
      {#if menu}
        <button class="icone" title="Ações" aria-label="Ações de {no.nome}"
          onclick={(e) => { e.stopPropagation(); if (!selSet.has(no.id)) sel = [no.id]; menuDoBotao(e, menu(no)); }}>
          <Icone nome="mais" />
        </button>
      {:else}<span></span>{/if}
    </div>
  {/each}
</div>

