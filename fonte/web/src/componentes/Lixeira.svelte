<script lang="ts">
  import { untrack } from 'svelte';
  import { Api, type No } from '../api.ts';
  import { app } from '../estado.svelte.ts';
  import { avisar, avisarErro, confirmar, mensagemErro } from '../avisos.svelte.ts';
  import { recarregar } from '../acoes.ts';
  import { plural } from '../formato.ts';
  import ListaItens from './ListaItens.svelte';
  import Icone from '../Icone.svelte';

  let itens = $state<No[] | null>(null);
  let erro = $state<string | null>(null);
  let sel = $state<string[]>([]);
  let ocupado = $state(false);

  $effect(() => {
    void app.versao;
    untrack(async () => {
      try { itens = (await Api.lixeira()).itens; erro = null; } catch (e) { erro = mensagemErro(e); }
    });
  });
  $effect(() => { document.title = 'Lixeira – Pugoticloud'; });

  $effect(() => {
    const ids = new Set((itens ?? []).map((i) => i.id));
    if (sel.some((s) => !ids.has(s))) sel = sel.filter((s) => ids.has(s));
  });

  const qtd = (n: number) => plural(n, 'item', 'itens');

  async function restaurar(ids: string[]) {
    ocupado = true;
    try {
      await Api.restaurar(ids);
      avisar(ids.length === 1 ? 'Item restaurado.' : `${qtd(ids.length)} restaurados.`);
      sel = [];
      recarregar();
    } catch (e) { avisarErro(e); } finally { ocupado = false; }
  }
  async function apagar(ids: string[], tudo = false) {
    const titulo = tudo ? 'Esvaziar a lixeira?' : `Apagar ${qtd(ids.length)} para sempre?`;
    if (!(await confirmar(titulo, 'Isso não pode ser desfeito.', 'Apagar para sempre', true))) return;
    ocupado = true;
    try {
      await Api.apagar(ids);
      avisar(tudo ? 'Lixeira esvaziada.' : 'Apagado para sempre.');
      sel = [];
      recarregar();
    } catch (e) { avisarErro(e); } finally { ocupado = false; }
  }
  const menu = (no: No) => [
    { rotulo: 'Restaurar', icone: 'restaurar' as const, acao: () => restaurar([no.id]) },
    { rotulo: 'Apagar para sempre', icone: 'lixeira' as const, acao: () => apagar([no.id]), perigo: true, sep: true },
  ];
</script>

<section class="tela">
  <div class="cabecalho">
    <h1>Lixeira</h1>
    {#if sel.length}
      <div class="acoes barra-selecao" role="toolbar" aria-label="Ações da seleção">
        <strong>{plural(sel.length, 'selecionado', 'selecionados')}</strong>
        <button disabled={ocupado} onclick={() => restaurar([...sel])}><Icone nome="restaurar" tam="p" /> Restaurar</button>
        <button class="perigo" disabled={ocupado} onclick={() => apagar([...sel])}><Icone nome="lixeira" tam="p" /> Apagar para sempre</button>
        <button class="icone" title="Limpar seleção" onclick={() => (sel = [])}><Icone nome="fechar" /></button>
      </div>
    {:else if itens?.length}
      <div class="acoes">
        <button class="perigo" disabled={ocupado} onclick={() => apagar(itens!.map((i) => i.id), true)}><Icone nome="lixeira" tam="p" /> Esvaziar lixeira</button>
      </div>
    {/if}
  </div>
  {#if erro}
    <p class="erro-texto">{erro}</p>
  {:else if !itens}
    <div class="carregando">Carregando…</div>
  {:else if !itens.length}
    <div class="vazio"><Icone nome="lixeira" tam="g" /><p>A lixeira está vazia.</p></div>
  {:else}
    <ListaItens {itens} bind:sel abrir={(no) => (sel = [no.id])} {menu} rotuloData="Excluído" dataDe={(n) => n.excluidoEm ?? n.modificadoEm} />
  {/if}
</section>
