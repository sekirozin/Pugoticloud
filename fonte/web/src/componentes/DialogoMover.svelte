<script lang="ts">
  import { Api, type Caminho, type No } from '../api.ts';
  import { app } from '../estado.svelte.ts';
  import { avisos, mensagemErro } from '../avisos.svelte.ts';
  import { moverPara, novaPasta } from '../acoes.ts';
  import { plural } from '../formato.ts';
  import { ui } from '../ui.svelte.ts';
  import Icone from '../Icone.svelte';

  // Montado só enquanto ui.mover existe (ver Layout).
  const pedido = ui.mover!;
  const inicio = app.eu?.raizId ?? '';
  let atual = $state(inicio);
  let caminho = $state<Caminho[]>([]);
  let pastas = $state<No[]>([]);
  let carregando = $state(true);
  let erro = $state<string | null>(null);
  let movendo = $state(false);

  const cmp = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' }).compare;
  const proibido = $derived(pedido.ids.includes(atual) || caminho.some((c) => pedido.ids.includes(c.id)));
  const mesmoLugar = $derived(atual === pedido.origem);

  async function abrir(id: string) {
    carregando = true;
    erro = null;
    try {
      const d = await Api.no(id);
      const lista: No[] = [];
      let cursor: string | null = null;
      // Só pastas importam aqui; percorre até 5 páginas para pastas muito cheias.
      for (let n = 0; n < 5; n++) {
        const p = await Api.itens(id, cursor, 1000);
        lista.push(...p.itens.filter((i) => i.tipo === 'pasta'));
        cursor = p.proximo;
        if (!cursor) break;
      }
      atual = id;
      caminho = d.caminho;
      pastas = lista.sort((a, b) => cmp(a.nome, b.nome));
    } catch (e) {
      erro = mensagemErro(e);
    } finally {
      carregando = false;
    }
  }
  void abrir(inicio);

  const fechar = () => (ui.mover = null);
  async function mover() {
    movendo = true;
    const ok = await moverPara(pedido.ids, atual);
    movendo = false;
    if (ok) fechar();
  }
  async function criar() {
    const no = await novaPasta(atual);
    if (no) await abrir(no.id);
  }
  const nome = (c: Caminho) => (c.id === app.eu?.raizId ? 'Meus arquivos' : c.nome);
  const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape' && !avisos.dialogo && !e.defaultPrevented) fechar(); };
</script>

<svelte:window onkeydown={tecla} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="fundo-modal" onclick={(e) => { if (e.target === e.currentTarget) fechar(); }}>
  <div class="modal" role="dialog" aria-modal="true" aria-label="Mover">
    <h2>Mover {plural(pedido.ids.length, 'item', 'itens')}</h2>
    <nav class="trilha pequeno" aria-label="Destino">
      {#each caminho as c, i (c.id)}
        {#if i > 0}<span class="sep">›</span>{/if}
        {#if i === caminho.length - 1}<span class="ultimo">{nome(c)}</span>
        {:else}<button class="texto" onclick={() => abrir(c.id)}>{nome(c)}</button>{/if}
      {/each}
    </nav>
    <div class="arvore">
      {#if carregando}
        <div class="carregando">Carregando…</div>
      {:else if erro}
        <p class="erro-texto">{erro}</p>
      {:else if !pastas.length}
        <div class="carregando">Nenhuma subpasta.</div>
      {:else}
        {#each pastas as p (p.id)}
          <button disabled={pedido.ids.includes(p.id)} onclick={() => abrir(p.id)}>
            <Icone nome="pasta" tam="p" /> <span class="cortar">{p.nome}</span>
          </button>
        {/each}
      {/if}
    </div>
    {#if proibido}<p class="erro-texto pequeno">Uma pasta não pode ir para dentro dela mesma.</p>{/if}
    <div class="botoes">
      <button class="texto" disabled={carregando} onclick={criar}><Icone nome="nova-pasta" tam="p" /> Nova pasta</button>
      <span class="cresce"></span>
      <button onclick={fechar}>Cancelar</button>
      <button class="primario" disabled={carregando || movendo || proibido || mesmoLugar || !!erro} onclick={mover}>
        {mesmoLugar ? 'Já está aqui' : 'Mover aqui'}
      </button>
    </div>
  </div>
</div>
