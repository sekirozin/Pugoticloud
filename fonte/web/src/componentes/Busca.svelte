<script lang="ts">
  import { untrack } from 'svelte';
  import { Api, type No } from '../api.ts';
  import { app, navegar } from '../estado.svelte.ts';
  import { mensagemErro } from '../avisos.svelte.ts';
  import { abrirArquivo, menuItem } from '../acoes.ts';
  import { plural } from '../formato.ts';
  import ListaItens from './ListaItens.svelte';
  import Icone from '../Icone.svelte';

  let { q }: { q: string } = $props();

  let itens = $state<No[] | null>(null);
  let erro = $state<string | null>(null);
  let sel = $state<string[]>([]);

  // Respostas fora de ordem (digitação rápida) são descartadas pelo contador.
  let pedido = 0;
  $effect(() => {
    void app.versao;
    const termo = q.trim();
    const n = ++pedido;
    untrack(async () => {
      if (!termo) { itens = []; return; }
      try {
        const r = (await Api.busca(termo)).itens;
        if (n === pedido) { itens = r; erro = null; }
      } catch (e) { if (n === pedido) erro = mensagemErro(e); }
    });
  });
  $effect(() => { document.title = `Busca: ${q} – Pugoticloud`; });

  function abrir(no: No) {
    if (no.tipo === 'pasta') navegar({ tela: 'pasta', id: no.id });
    else abrirArquivo(itens ?? [], no, true);
  }
  const menu = (no: No) => [
    ...(no.paiId ? [{ rotulo: 'Abrir local', icone: 'pasta' as const, acao: () => navegar({ tela: 'pasta', id: no.paiId }) }] : []),
    ...menuItem(no, itens ?? [], { escrita: true, dono: true, origem: no.paiId }),
  ];
</script>

<section class="tela">
  <div class="cabecalho">
    <h1>Resultados para “{q}”</h1>
    {#if itens?.length}<span class="suave">{plural(itens.length, 'item', 'itens')}{itens.length >= 100 ? ' (mostrando os 100 primeiros)' : ''}</span>{/if}
  </div>
  {#if erro}
    <p class="erro-texto">{erro}</p>
  {:else if !itens}
    <div class="carregando">Buscando…</div>
  {:else if !itens.length}
    <div class="vazio"><Icone nome="busca" tam="g" /><p>Nada encontrado.</p></div>
  {:else}
    <ListaItens {itens} bind:sel {abrir} {menu} />
  {/if}
</section>
