<script lang="ts">
  import { Api } from '../api.ts';
  import { app, carregarEu } from '../estado.svelte.ts';
  import { mensagemErro } from '../avisos.svelte.ts';

  let login = $state('');
  let erro = $state<string | null>(null);
  let ocupado = $state(false);

  async function entrar(e: Event) {
    e.preventDefault();
    const l = login.trim().toLowerCase();
    if (!/^[a-z0-9_.-]{2,32}$/.test(l)) { erro = 'Use de 2 a 32 letras minúsculas, números, ponto, hífen ou sublinhado.'; return; }
    ocupado = true; erro = null;
    try { await Api.entrarDev(l); await carregarEu(); }
    catch (x) { erro = mensagemErro(x); }
    finally { ocupado = false; }
  }
</script>

<main class="login">
  <div class="cartao">
    <div class="marca-app"><img src="/icone.svg?v=pugoti-solid-20261206" alt="" /><span>Pugoticloud</span></div>
    {#if !app.config}
      <p class="erro-texto">Não foi possível falar com o servidor. Recarregue a página.</p>
    {:else}
      {#if app.config.loginPugotilab && app.config.urlLogin}
        <a class="botao primario" href={app.config.urlLogin} data-externo>Entrar com a conta PugotiLab</a>
      {/if}
      {#if app.config.loginDev}
        <form onsubmit={entrar}>
          <label class="campo"><span>Login de desenvolvimento</span>
            <input bind:value={login} autocomplete="username" required disabled={ocupado} /></label>
          <button class="primario" disabled={ocupado}>{ocupado ? 'Entrando…' : 'Entrar'}</button>
        </form>
      {/if}
      {#if !app.config.loginDev && !(app.config.loginPugotilab && app.config.urlLogin)}
        <p class="suave">Nenhuma forma de login está habilitada neste servidor.</p>
      {/if}
      {#if erro}<p class="erro-texto">{erro}</p>{/if}
    {/if}
  </div>
</main>
