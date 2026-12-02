<script lang="ts">
  import Icone from '../Icone.svelte';
  import { ui, alternarVisao, type Visao } from '../ui.svelte.ts';
  $effect(() => { document.title = 'Configurações – Pugoticloud'; });
  function mudar(visao: Visao) { if (ui.visao !== visao) alternarVisao(); }
</script>

<section class="tela configuracoes-pagina">
  <div class="cabecalho"><h1>Configurações</h1></div>
  <section class="configuracoes-secao" aria-labelledby="config-aparencia">
    <h2 id="config-aparencia">Aparência</h2>
  <label class="campo">
    <span>Visualização dos arquivos</span>
    <select value={ui.visao} onchange={(e) => mudar(e.currentTarget.value as Visao)}>
      <option value="lista">Lista</option>
      <option value="grade">Grade</option>
    </select>
  </label>
  </section>
  <section class="configuracoes-secao" aria-labelledby="config-dispositivos">
    <h2 id="config-dispositivos">Dispositivos</h2>
    <a class="conta-item" href="/dispositivos"><Icone nome="dispositivo" />Gerenciar dispositivos</a>
  </section>
</section>
