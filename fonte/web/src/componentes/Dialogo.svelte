<script lang="ts">
  import { avisos } from '../avisos.svelte.ts';

  let valor = $state('');
  let erro = $state<string | null>(null);
  let campo = $state<HTMLInputElement | null>(null);
  let botaoOk = $state<HTMLButtonElement | null>(null);

  $effect(() => {
    const d = avisos.dialogo;
    if (!d) return;
    valor = d.campo?.valor ?? '';
    erro = null;
    queueMicrotask(() => {
      if (campo) {
        campo.focus();
        const ponto = valor.lastIndexOf('.');
        campo.setSelectionRange(0, ponto > 0 ? ponto : valor.length);
      } else botaoOk?.focus();
    });
  });

  function ok(e?: Event) {
    e?.preventDefault();
    const d = avisos.dialogo;
    if (!d) return;
    if (d.campo) {
      const v = valor.trim();
      erro = d.campo.validar?.(v) ?? (v ? null : 'Preencha o campo.');
      if (erro) return;
      d.resolver(v);
    } else d.resolver(true);
  }
  const cancelar = () => avisos.dialogo?.resolver(avisos.dialogo.campo ? null : false);
  const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape' && avisos.dialogo) { e.preventDefault(); cancelar(); } };
</script>

<svelte:window onkeydown={tecla} />

{#if avisos.dialogo}
  {@const d = avisos.dialogo}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="fundo-modal dialogo-sistema" onclick={(e) => { if (e.target === e.currentTarget) cancelar(); }}>
    <div role="dialog" aria-modal="true" aria-label={d.titulo}>
    <form class="modal" onsubmit={ok}>
      <h2>{d.titulo}</h2>
      {#if d.texto}<p>{d.texto}</p>{/if}
      {#if d.campo}
        <label class="campo">
          <span>{d.campo.rotulo}</span>
          <input bind:this={campo} bind:value={valor} type={d.campo.tipo ?? 'text'} autocomplete="off" />
        </label>
        {#if erro}<p class="erro-texto">{erro}</p>{/if}
      {/if}
      <div class="botoes">
        <button type="button" onclick={cancelar}>Cancelar</button>
        <button bind:this={botaoOk} type="submit" class={d.perigo ? 'perigo' : 'primario'}>{d.ok}</button>
      </div>
    </form>
    </div>
  </div>
{/if}
