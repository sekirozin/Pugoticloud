<script lang="ts">
  import { untrack } from 'svelte';
  import { Api, type Compartilhado, type No } from '../api.ts';
  import { app, navegar } from '../estado.svelte.ts';
  import { mensagemErro } from '../avisos.svelte.ts';
  import { abrirArquivo, menuItem } from '../acoes.ts';
  import ListaItens from './ListaItens.svelte';
  import Icone from '../Icone.svelte';

  let itens = $state<Compartilhado[] | null>(null);
  let erro = $state<string | null>(null);
  let sel = $state<string[]>([]);

  $effect(() => {
    void app.versao;
    untrack(async () => {
      try { itens = (await Api.compartilhados()).itens; erro = null; } catch (e) { erro = mensagemErro(e); }
    });
  });
  $effect(() => { document.title = 'Compartilhados comigo – Pugoticloud'; });

  const dados = (no: No) => itens?.find((i) => i.id === no.id);
  function abrir(no: No) {
    if (no.tipo === 'pasta') navegar({ tela: 'pasta', id: no.id });
    else abrirArquivo(itens ?? [], no, dados(no)?.permissao === 'escrita');
  }
  const menu = (no: No) => menuItem(no, itens ?? [], { escrita: dados(no)?.permissao === 'escrita', dono: false, origem: null });
</script>

<section class="tela">
  <div class="cabecalho"><h1>Compartilhados comigo</h1></div>
  {#if erro}
    <p class="erro-texto">{erro}</p>
  {:else if !itens}
    <div class="carregando">Carregando…</div>
  {:else if !itens.length}
    <div class="vazio"><Icone nome="compartilhar" tam="g" /><p>Ninguém compartilhou nada com você ainda.</p></div>
  {:else}
    <ListaItens {itens} bind:sel {abrir} {menu}>
      {#snippet extra(no)}
        {@const c = dados(no)}
        {#if c}de {c.donoNome || c.donoLogin} · {c.permissao === 'escrita' ? 'pode editar' : 'somente leitura'}{/if}
      {/snippet}
    </ListaItens>
  {/if}
</section>
