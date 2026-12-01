<script lang="ts">
  import { ui } from '../ui.svelte.ts';
  import Icone from '../Icone.svelte';

  let el = $state<HTMLDivElement | null>(null);
  let w = $state(0);
  let h = $state(0);

  // Mantém o menu dentro da janela (abre para a esquerda/para cima quando não cabe).
  const x = $derived(ui.menu ? Math.max(8, Math.min(ui.menu.x, innerWidth - w - 8)) : 0);
  const y = $derived(ui.menu ? (ui.menu.y + h + 8 > innerHeight ? Math.max(8, ui.menu.y - h) : ui.menu.y) : 0);

  $effect(() => {
    if (ui.menu && el) (el.querySelector('button') as HTMLButtonElement | null)?.focus();
  });

  const fechar = () => (ui.menu = null);
  function escolher(f: () => void) { fechar(); f(); }

  function fora(e: PointerEvent) {
    if (ui.menu && el && !el.contains(e.target as Node)) fechar();
  }
  function tecla(e: KeyboardEvent) {
    if (!ui.menu || !el) return;
    if (e.key === 'Escape') { e.preventDefault(); fechar(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const bs = Array.from(el.querySelectorAll('button'));
    const i = bs.indexOf(document.activeElement as HTMLButtonElement);
    const n = e.key === 'ArrowDown' ? (i + 1) % bs.length : (i - 1 + bs.length) % bs.length;
    bs[n]?.focus();
  }
</script>

<svelte:window onpointerdown={fora} onkeydown={tecla} onresize={fechar} onblur={fechar} />

{#if ui.menu}
  <div class="menu" role="menu" bind:this={el} bind:clientWidth={w} bind:clientHeight={h} style:left="{x}px" style:top="{y}px">
    {#each ui.menu.itens as it (it.rotulo)}
      {#if it.sep}<hr />{/if}
      <button role="menuitem" class:perigo-texto={it.perigo} onclick={() => escolher(it.acao)}>
        <Icone nome={it.icone} tam="p" /> {it.rotulo}
      </button>
    {/each}
  </div>
{/if}
