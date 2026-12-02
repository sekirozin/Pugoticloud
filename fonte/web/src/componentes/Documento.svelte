<script lang="ts">
  // Janela dos leitores de documentos (PDF, planilha, Word), somente leitura. Montada só enquanto
  // ui.documento existe (ver Layout). Cada leitor vem num pedaço separado do JS, baixado só ao abrir.
  import { ui } from '../ui.svelte.ts';
  import { avisos } from '../avisos.svelte.ts';
  import { baixar } from '../acoes.ts';
  import { bytes } from '../formato.ts';
  import Icone from '../Icone.svelte';

  const { no, tipo } = ui.documento!;


  const fechar = () => (ui.documento = null);
  function tecla(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented && !avisos.dialogo && !ui.menu) { e.preventDefault(); fechar(); }
  }
  const icone = 'pdf';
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
    {/if}
  </div>
</div>
