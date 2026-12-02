<script lang="ts">
  import { tick } from 'svelte';
  import { app } from '../estado.svelte.ts';
  import Icone from '../Icone.svelte';

  let { aoSair }: { aoSair: () => Promise<void> } = $props();
  let aberto = $state(false);
  let fotoFalhou = $state(false);
  let ocupado = $state(false);
  let raiz: HTMLDivElement;
  let botao: HTMLButtonElement;
  let painel = $state<HTMLDivElement>();
  let perfil = $state('');
  const nome = $derived(app.eu?.nome || app.eu?.login || 'Conta Pugotilab');
  $effect(() => { void app.eu?.avatar; fotoFalhou = false; });
  $effect(() => { void app.rota; aberto = false; });

  async function abrir(focar = false) {
    const url = new URL('/auth/profile', app.config?.urlLogin || 'https://pugotilab.com');
    url.searchParams.set('return', location.href);
    perfil = url.href;
    aberto = true;
    if (focar) { await tick(); painel?.querySelector<HTMLElement>('[role="menuitem"]')?.focus(); }
  }
  function fora(e: PointerEvent | FocusEvent) {
    if (aberto && e.target instanceof Node && !raiz.contains(e.target)) aberto = false;
  }
  function teclado(e: KeyboardEvent) {
    if (!aberto || !raiz.contains(e.target as Node)) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); aberto = false; botao.focus(); }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const itens = Array.from(painel?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
      const i = itens.indexOf(document.activeElement as HTMLElement);
      const proximo = e.key === 'Home' ? 0 : e.key === 'End' ? itens.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + itens.length) % itens.length;
      itens[proximo]?.focus();
    }
  }
  async function logout() {
    if (ocupado) return;
    ocupado = true; aberto = false;
    try { await aoSair(); } finally { ocupado = false; }
  }
</script>

<svelte:window onpointerdown={fora} onfocusin={fora} />
<!-- O handler de teclado pertence ao grupo de controles focáveis. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="usuario" bind:this={raiz} onkeydown={teclado}>
  <button class="conta-gatilho" bind:this={botao} aria-label={`Menu da conta de ${nome}`}
    aria-haspopup="menu" aria-expanded={aberto} aria-controls="menu-conta" disabled={ocupado}
    onclick={() => aberto ? aberto = false : abrir()}
    onkeydown={e => { if (!aberto && e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); void abrir(true); } }}>
    <span class="avatar">{#if app.eu?.avatar && !fotoFalhou}<img src={app.eu.avatar} alt="" onerror={() => fotoFalhou = true} />{:else}{nome.slice(0, 1).toUpperCase()}{/if}</span>
    <span class="nome cortar">{nome}</span><Icone nome="baixo" tam="p" />
  </button>
  {#if aberto}
    <div id="menu-conta" class="conta-menu" role="menu" aria-label="Conta Pugotilab" bind:this={painel}>
      <div class="conta-resumo" role="presentation">
        <span class="avatar">{#if app.eu?.avatar && !fotoFalhou}<img src={app.eu.avatar} alt="" onerror={() => fotoFalhou = true} />{:else}{nome.slice(0, 1).toUpperCase()}{/if}</span>
        <div><strong>{nome}</strong><small>@{app.eu?.login}</small></div>
      </div>
      <a class="conta-item" role="menuitem" href={perfil} data-externo><Icone nome="usuario" />Perfil</a>
      <button class="conta-item conta-logout" role="menuitem" onclick={logout}><Icone nome="sair" />Logout</button>
    </div>
  {/if}
</div>
