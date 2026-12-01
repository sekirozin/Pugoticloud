<script lang="ts">
  import { avisos, fechar } from '../avisos.svelte.ts';
  import Icone from '../Icone.svelte';
</script>

<div class="toasts" aria-live="polite">
  {#each avisos.toasts as t (t.id)}
    <div class="toast" class:erro={t.tipo === 'erro'} role={t.tipo === 'erro' ? 'alert' : 'status'}>
      <span class="cresce">{t.texto}</span>
      <button class="icone" title="Fechar" onclick={() => fechar(t.id)}><Icone nome="fechar" /></button>
    </div>
  {/each}
</div>
