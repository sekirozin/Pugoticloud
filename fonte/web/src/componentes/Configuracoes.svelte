<script lang="ts">
  import { ui, alternarVisao, type Visao } from '../ui.svelte.ts';
  $effect(() => { document.title = 'Aparência – Configurações – Pugoticloud'; });
  function mudar(visao: Visao) { if (ui.visao !== visao) alternarVisao(); }
</script>

<section class="tela configuracoes-pagina">
  <div class="cabecalho"><h1>Aparência</h1></div>
  <section class="configuracoes-secao" aria-label="Visualização">
  <label class="campo">
    <span>Visualização dos arquivos</span>
    <select value={ui.visao} onchange={(e) => mudar(e.currentTarget.value as Visao)}>
      <option value="lista">Lista</option>
      <option value="grade">Grade</option>
    </select>
  </label>
  </section>
</section>
