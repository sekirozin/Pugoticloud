<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Api, type No } from '../api.ts';
  import { navegar } from '../estado.svelte.ts';
  import { abrirPrevia } from '../acoes.ts';
  import { avisos, mensagemErro } from '../avisos.svelte.ts';
  import { ui } from '../ui.svelte.ts';
  import { bytes, genero } from '../formato.ts';
  import Icone from '../Icone.svelte';

  let painel: HTMLDialogElement;
  let campo: HTMLInputElement;
  let gatilho: HTMLButtonElement;
  let aberta = $state(false);
  let texto = $state('');
  let itens = $state<No[]>([]);
  let erro = $state('');
  let buscando = $state(false);
  let pedido = 0;
  let espera: ReturnType<typeof setTimeout>;

  async function abrir() {
    if (document.querySelector('[aria-modal="true"], dialog[open]')) return;
    texto = ''; itens = []; erro = ''; buscando = false;
    aberta = true;
    painel.showModal();
    await tick();
    campo.focus();
  }
  function fechar() {
    ++pedido;
    clearTimeout(espera);
    aberta = false;
    painel.close();
    gatilho.focus();
  }
  function buscar() {
    const atual = ++pedido;
    const q = texto.trim();
    clearTimeout(espera);
    itens = []; erro = ''; buscando = !!q;
    if (!q) return;
    espera = setTimeout(async () => {
      try {
        const resposta = await Api.busca(q);
        if (atual === pedido && aberta) itens = resposta.itens;
      } catch (e) {
        if (atual === pedido && aberta) erro = mensagemErro(e);
      } finally {
        if (atual === pedido && aberta) buscando = false;
      }
    }, 250);
  }
  function selecionar(no: No) {
    const resultados = itens;
    fechar();
    if (no.tipo === 'pasta') navegar({ tela: 'pasta', id: no.id });
    else abrirPrevia(resultados, no);
  }
  onMount(() => {
    const tecla = (e: KeyboardEvent) => {
      if (aberta) {
        // A busca recebe as teclas antes dos atalhos do explorador.
        e.stopImmediatePropagation();
        if (e.key === 'Escape') { e.preventDefault(); fechar(); }
        else if (e.key === 'Tab') {
          const focaveis = [...painel.querySelectorAll<HTMLElement>('input, button')];
          const primeiro = focaveis[0];
          const ultimo = focaveis.at(-1);
          if (e.shiftKey && document.activeElement === primeiro) { e.preventDefault(); ultimo?.focus(); }
          else if (!e.shiftKey && document.activeElement === ultimo) { e.preventDefault(); primeiro?.focus(); }
        }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const botoes = [...painel.querySelectorAll<HTMLButtonElement>('.pesquisa-item')];
          const pos = botoes.indexOf(document.activeElement as HTMLButtonElement);
          if (document.activeElement === campo && e.key === 'ArrowDown' && botoes.length) {
            e.preventDefault(); botoes[0].focus();
          } else if (pos >= 0) {
            e.preventDefault();
            if (e.key === 'ArrowUp' && pos === 0) campo.focus();
            else botoes[pos + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
          }
        } else if (e.key === 'Enter' && document.activeElement === campo && itens.length) {
          e.preventDefault(); selecionar(itens[0]);
        }
        return;
      }
      // Com uma janela modal aberta (editor, mover, diálogo) o atalho é dela: no editor, Ctrl+Y é refazer.
      if (ui.editor || ui.escritorio || ui.mover || avisos.dialogo) return;
      // composedPath enxerga dentro do Shadow DOM do editor (e.target seria só o hospedeiro).
      const editavel = e.composedPath().some((n) => n instanceof Element && n.matches('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
      if (!e.defaultPrevented && !editavel && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'y') {
        e.preventDefault(); e.stopImmediatePropagation(); void abrir();
      }
    };
    window.addEventListener('keydown', tecla, true);
    return () => { ++pedido; clearTimeout(espera); window.removeEventListener('keydown', tecla, true); };
  });
</script>

<button bind:this={gatilho} class="icone pesquisa-gatilho" aria-label="Buscar arquivos e pastas" title="Buscar (Ctrl + Y)" aria-keyshortcuts="Control+Y Meta+Y" onclick={abrir}>
  <Icone nome="busca" />
</button>
<!-- Diálogo com conteúdo e visual próprios; showModal fornece foco contido e fundo inerte. -->
<dialog bind:this={painel} class="pesquisa-modal" aria-label="Buscar arquivos e pastas" oncancel={(e) => { e.preventDefault(); fechar(); }} onclick={(e) => { if (e.target === painel) fechar(); }}>
  <div class="pesquisa-painel">
    <div class="pesquisa-campo">
      <Icone nome="busca" />
      <input bind:this={campo} bind:value={texto} oninput={buscar} type="search" autocomplete="off" placeholder="Buscar arquivos e pastas…" aria-label="Buscar arquivos e pastas" />
      <button class="pesquisa-fechar" aria-label="Fechar busca" onclick={fechar}>ESC</button>
    </div>
    <div class="pesquisa-conteudo" aria-live="polite" aria-busy={buscando}>
      {#if !texto.trim()}
        <div class="pesquisa-vazio"><Icone nome="busca" tam="g" /><span>Busque seus arquivos e pastas</span></div>
      {:else if buscando}
        <p class="pesquisa-vazio">Buscando…</p>
      {:else if erro}
        <p class="pesquisa-vazio erro-texto">{erro}</p>
      {:else if !itens.length}
        <p class="pesquisa-vazio">Nenhum resultado encontrado.</p>
      {:else}
        <div class="pesquisa-resultados">
          {#each itens as no (no.id)}
            <button class="pesquisa-item" onclick={() => selecionar(no)}>
              <span class="pesquisa-tipo" class:pasta={no.tipo === 'pasta'}><Icone nome={genero(no)} /></span>
              <span class="pesquisa-texto"><strong>{no.nome}</strong><small>{no.tipo === 'pasta' ? 'Pasta' : bytes(no.tamanho)}</small></span>
              <Icone nome="dir" tam="p" />
            </button>
          {/each}
        </div>
        {#if itens.length >= 100}<p class="pesquisa-limite">Mostrando os 100 primeiros itens. Refine sua pesquisa.</p>{/if}
      {/if}
    </div>
  </div>
</dialog>
