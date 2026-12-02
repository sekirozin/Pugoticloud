<script lang="ts">
  import { onMount } from 'svelte';
  import { iniciarCamadas } from './camadas.svelte.ts';
  import { app, iniciar, linkInterno } from './estado.svelte.ts';
  import { avisarErro } from './avisos.svelte.ts';
  import Login from './componentes/Login.svelte';
  import Layout from './componentes/Layout.svelte';
  import Publico from './componentes/Publico.svelte';
  import Avisos from './componentes/Avisos.svelte';
  import Dialogo from './componentes/Dialogo.svelte';

  onMount(() => { iniciarCamadas(); iniciar().catch(avisarErro); });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="raiz" onclick={linkInterno}>
  {#if app.rota.tela === 'publico'}
    <Publico token={app.rota.token} pasta={app.rota.pasta} />
  {:else if app.sessao === 'carregando'}
    <div class="carregando">Carregando…</div>
  {:else if app.sessao === 'nao'}
    <Login />
  {:else}
    <Layout />
  {/if}
</div>
<Avisos />
<Dialogo />
