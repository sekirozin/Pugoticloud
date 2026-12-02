<script lang="ts">
  // Janela dos leitores de documentos (PDF, planilha, Word), somente leitura. Montada só enquanto
  // ui.documento existe (ver Layout). Cada leitor vem num pedaço separado do JS, baixado só ao abrir.
  import { urlConteudo } from '../api.ts';
  import { ui } from '../ui.svelte.ts';
  import { avisos } from '../avisos.svelte.ts';
  import { baixar } from '../acoes.ts';
  import { bytes } from '../formato.ts';
  import Icone from '../Icone.svelte';

  const { no, tipo } = ui.documento!;

  async function dados(): Promise<ArrayBuffer> {
    const r = await fetch(urlConteudo(no.id), { credentials: 'same-origin' });
    if (!r.ok) throw new Error(`erro ${r.status} ao baixar o arquivo`);
    return r.arrayBuffer();
  }

  const fechar = () => (ui.documento = null);
  function tecla(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented && !avisos.dialogo && !ui.menu) { e.preventDefault(); fechar(); }
  }
  const icone = tipo === 'pdf' ? 'pdf' : tipo === 'planilha' ? 'planilha' : 'documento';
</script>

<svelte:window onkeydown={tecla} />

<div class="leitor-doc" role="dialog" aria-modal="true" aria-label={no.nome}>
  <header class="leitor-doc-barra">
    <Icone nome={icone} />
    <strong class="cresce cortar" title={no.nome}>{no.nome}</strong>
    <span class="suave pequeno">{bytes(no.tamanho)} · somente leitura</span>
    <button class="icone" title="Baixar" aria-label="Baixar" onclick={() => baixar(no)}><Icone nome="baixar" /></button>
    <button class="icone" title="Fechar (Esc)" aria-label="Fechar" onclick={fechar}><Icone nome="fechar" /></button>
  </header>
  <div class="leitor-doc-corpo">
    {#if tipo === 'pdf'}
      {#await import('./LeitorPdf.svelte')}
        <div class="carregando">Abrindo leitor de PDF…</div>
      {:then m}
        <m.default {no} />
      {:catch e}
        <div class="vazio"><p class="erro-texto">Não foi possível carregar o leitor: {e.message}</p></div>
      {/await}
    {:else}
      {#await Promise.all([dados(), tipo === 'planilha' ? import('./LeitorPlanilha.svelte') : import('./LeitorWord.svelte')])}
        <div class="carregando">Abrindo…</div>
      {:then [buffer, m]}
        <m.default dados={buffer} />
      {:catch e}
        <div class="vazio"><p class="erro-texto">Não foi possível abrir: {e.message}</p></div>
      {/await}
    {/if}
  </div>
</div>
