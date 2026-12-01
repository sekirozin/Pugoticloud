<script lang="ts">
  import { untrack } from 'svelte';
  import { Api, type Dispositivo } from '../api.ts';
  import { app } from '../estado.svelte.ts';
  import { avisar, avisarErro, confirmar, mensagemErro } from '../avisos.svelte.ts';
  import { dataHora } from '../formato.ts';
  import Icone from '../Icone.svelte';

  let lista = $state<Dispositivo[] | null>(null);
  let erro = $state<string | null>(null);

  async function carregar() {
    try { lista = (await Api.dispositivos()).dispositivos; erro = null; } catch (e) { erro = mensagemErro(e); }
  }
  $effect(() => { void app.versao; untrack(carregar); });
  $effect(() => { document.title = 'Dispositivos – Pugoticloud'; });

  const agora = Date.now();
  const situacao = (d: Dispositivo) =>
    d.revogadoEm ? 'removido' : d.expiraEm && d.expiraEm < agora ? 'expirado' : 'ativo';

  async function remover(d: Dispositivo) {
    if (!(await confirmar(`Remover “${d.nome}”?`, 'O aplicativo desse computador para de sincronizar até ser conectado de novo.', 'Remover', true))) return;
    try { await Api.removerDispositivo(d.id); avisar('Dispositivo removido.'); await carregar(); } catch (e) { avisarErro(e); }
  }
</script>

<section class="tela">
  <div class="cabecalho"><h1>Dispositivos</h1></div>
  <p class="suave">Computadores com o aplicativo Pugoticloud conectados à sua conta.</p>
  {#if erro}
    <p class="erro-texto">{erro}</p>
  {:else if !lista}
    <div class="carregando">Carregando…</div>
  {:else if !lista.length}
    <div class="vazio"><Icone nome="dispositivo" tam="g" /><p>Nenhum computador conectado.</p></div>
  {:else}
    <div class="cartoes">
      {#each lista as d (d.id)}
        {@const s = situacao(d)}
        <div class="cartao-item">
          <Icone nome="dispositivo" />
          <div class="coluna cresce">
            <span class="cortar">{d.nome} <span class="selo" class:acento={s === 'ativo'}>{s}</span></span>
            <span class="pequeno suave">Conectado em {dataHora(d.criadoEm)}{d.expiraEm ? ' · expira em ' + dataHora(d.expiraEm) : ''}</span>
          </div>
          {#if s === 'ativo'}
            <button class="icone" title="Remover" onclick={() => remover(d)}><Icone nome="lixeira" /></button>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</section>
