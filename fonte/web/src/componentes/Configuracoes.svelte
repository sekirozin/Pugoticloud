<script lang="ts">
  import Icone from '../Icone.svelte';
  import { aparencia, modos, paletas, escolherModo, escolherPaleta, modoFixo } from '../aparencia.svelte.ts';
  const cores = paletas.filter(p => !('modo' in p));
  const completos = paletas.filter(p => 'modo' in p);
  import { ui, alternarVisao, type Visao } from '../ui.svelte.ts';
  $effect(() => { document.title = 'Aparência – Configurações – CLOUD'; });
  function mudar(visao: Visao) { if (ui.visao !== visao) alternarVisao(); }
</script>

<section class="tela configuracoes-pagina">
  <div class="cabecalho"><h1>Aparência</h1></div>
  <section class="configuracoes-secao" aria-label="Tema">
    <h2>Modo</h2>
    {#if modoFixo(aparencia.paleta)}<p class="suave pequeno">Este tema tem fundo próprio ({modoFixo(aparencia.paleta)}). O modo volta a valer ao escolher uma cor de destaque.</p>{/if}
    <div class="tema-modos" role="group" aria-label="Modo">
      {#each modos as modo}
        <button aria-pressed={aparencia.modo === modo.id} disabled={!!modoFixo(aparencia.paleta)} onclick={() => escolherModo(modo.id)}>{modo.nome}</button>
      {/each}
    </div>
    <h2>Cor de destaque</h2>
    <div class="tema-paletas" role="group" aria-label="Cor de destaque">
      {#each cores as paleta}
        <button class="tema-paleta" aria-label={`Cor ${paleta.nome}`} aria-pressed={aparencia.paleta === paleta.id} onclick={() => escolherPaleta(paleta.id)}>
          <span class={`tema-amostra pc-cor-${paleta.id}`}>{#if aparencia.paleta === paleta.id}<Icone nome="ok" />{/if}</span>
          <span>{paleta.nome}</span>
        </button>
      {/each}
    </div>
    <h2>Temas completos</h2>
    <div class="tema-paletas" role="group" aria-label="Tema completo">
      {#each completos as paleta}
        <button class="tema-paleta" aria-label={`Tema ${paleta.nome}`} aria-pressed={aparencia.paleta === paleta.id} onclick={() => escolherPaleta(paleta.id)}>
          <span class={`tema-amostra pc-cor-${paleta.id}`}>{#if aparencia.paleta === paleta.id}<Icone nome="ok" />{/if}</span>
          <span>{paleta.nome}</span>
        </button>
      {/each}
    </div>
    <p class="suave pequeno">Sua escolha é salva neste navegador.</p>
  </section>
  <section class="configuracoes-secao" aria-label="Visualização">
    <h2>Arquivos</h2>
  <label class="campo">
    <span>Visualização dos arquivos</span>
    <select value={ui.visao} onchange={(e) => mudar(e.currentTarget.value as Visao)}>
      <option value="lista">Lista</option>
      <option value="grade">Grade</option>
    </select>
  </label>
  </section>
</section>
