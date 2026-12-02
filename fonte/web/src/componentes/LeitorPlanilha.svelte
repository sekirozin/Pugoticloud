<script lang="ts">
  // Leitor de planilhas (somente leitura) com SheetJS: abas, letras de coluna, números de linha e
  // cabeçalho fixo. Mostra os valores já formatados como no Excel (fórmulas não são recalculadas).
  import * as XLSX from 'xlsx';
  import { nomeColuna } from '../documentos.ts';

  let { dados }: { dados: ArrayBuffer } = $props();

  const LOTE = 500;
  const MAX_COLUNAS = 200;

  type Celula = { texto: string; numero: boolean };
  const livro = $derived(XLSX.read(new Uint8Array(dados), { type: 'array', dense: true, cellDates: true, cellStyles: false, sheetStubs: false }));
  const abas = $derived(livro.SheetNames.map((nome, i) => ({ nome, oculta: (livro.Workbook?.Sheets?.[i]?.Hidden ?? 0) > 0 })));
  let escolhida = $state<string | null>(null);
  const aba = $derived(escolhida ?? abas.find((a) => !a.oculta)?.nome ?? abas[0]?.nome ?? '');
  let limite = $state(LOTE);

  const planilha = $derived.by(() => {
    const ws = livro.Sheets[aba];
    if (!ws || !ws['!ref']) return { linhas: [] as Celula[][], colunas: 0, total: 0, inicioLinha: 0, cortouColunas: false };
    const faixa = XLSX.utils.decode_range(ws['!ref']);
    const colunas = Math.min(faixa.e.c - faixa.s.c + 1, MAX_COLUNAS);
    const total = faixa.e.r - faixa.s.r + 1;
    const denso = (ws as { '!data'?: Array<Array<XLSX.CellObject | undefined> | undefined> })['!data'] ?? [];
    const linhas: Celula[][] = [];
    for (let r = faixa.s.r; r <= Math.min(faixa.e.r, faixa.s.r + limite - 1); r++) {
      const linha: Celula[] = [];
      for (let c = faixa.s.c; c < faixa.s.c + colunas; c++) {
        const cel = denso[r]?.[c];
        const texto = cel ? (cel.w ?? (cel.v instanceof Date ? cel.v.toLocaleString('pt-BR') : String(cel.v ?? ''))) : '';
        linha.push({ texto, numero: cel?.t === 'n' });
      }
      linhas.push(linha);
    }
    return { linhas, colunas, total, inicioLinha: faixa.s.r, inicioColuna: faixa.s.c, cortouColunas: faixa.e.c - faixa.s.c + 1 > MAX_COLUNAS };
  });

  function trocarAba(nome: string) { escolhida = nome; limite = LOTE; }
</script>

<div class="leitor-planilha">
  <div class="planilha-tabela">
    {#if !planilha.linhas.length}
      <div class="vazio"><p>Esta aba está vazia.</p></div>
    {:else}
      <table>
        <thead>
          <tr><th class="canto"></th>{#each { length: planilha.colunas } as _, c (c)}<th>{nomeColuna((planilha.inicioColuna ?? 0) + c)}</th>{/each}</tr>
        </thead>
        <tbody>
          {#each planilha.linhas as linha, r (r)}
            <tr>
              <th>{planilha.inicioLinha + r + 1}</th>
              {#each linha as cel, c (c)}<td class:numero={cel.numero} title={cel.texto.length > 40 ? cel.texto : undefined}>{cel.texto}</td>{/each}
            </tr>
          {/each}
        </tbody>
      </table>
      {#if planilha.total > planilha.linhas.length}
        <div class="planilha-mais">
          <span class="suave">Mostrando {planilha.linhas.length.toLocaleString('pt-BR')} de {planilha.total.toLocaleString('pt-BR')} linhas.</span>
          <button onclick={() => (limite += LOTE * 4)}>Mostrar mais</button>
        </div>
      {/if}
      {#if planilha.cortouColunas}<p class="suave pequeno planilha-aviso">Mostrando as primeiras {MAX_COLUNAS} colunas.</p>{/if}
    {/if}
  </div>
  {#if abas.length > 1}
    <nav class="planilha-abas" aria-label="Abas da planilha">
      {#each abas as a (a.nome)}
        <button class:atual={a.nome === aba} aria-pressed={a.nome === aba} onclick={() => trocarAba(a.nome)} title={a.oculta ? 'Aba oculta no arquivo' : a.nome}>
          {a.nome}{a.oculta ? ' (oculta)' : ''}
        </button>
      {/each}
    </nav>
  {/if}
</div>
