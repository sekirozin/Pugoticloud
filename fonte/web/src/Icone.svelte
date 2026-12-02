<script lang="ts" module>
  // Ícones de traço (stroke = currentColor), desenhados em grade 24×24.
  const D = {
    configuracoes: ['M10 3h4l.5 2.5 2 1.2 2.4-.8 2 3.4-1.9 1.7v2l1.9 1.7-2 3.4-2.4-.8-2 1.2L14 21h-4l-.5-2.5-2-1.2-2.4.8-2-3.4L5 13v-2L3.1 9.3l2-3.4 2.4.8 2-1.2z', 'M15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0'],
    usuario: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2'],
    baixo: ['M6 9l6 6 6-6'],
    pasta: ['M3 7.5A2.5 2.5 0 0 1 5.5 5h3.6l2 2h7.4A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z'],
    'nova-pasta': ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M12 10v6', 'M9 13h6'],
    arquivo: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5'],
    imagem: ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M4 16l5-5 4 4 2-2 5 5', 'M15.5 8.5h.01'],
    video: ['M4 6h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z', 'M16 10l5-3v10l-5-3'],
    audio: ['M9 18V5l11-2v13', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M17 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
    pdf: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M8 13h8', 'M8 17h5'],
    texto: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M8 12h8', 'M8 15h8', 'M8 18h5'],
    nuvem: ['M7 18a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z'],
    compartilhar: ['M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M8 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M2 20c0-3 2.7-5 6-5s6 2 6 5', 'M14 15.5c.6-.3 1.3-.5 2-.5 3.3 0 6 2 6 5'],
    lixeira: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
    busca: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M20 20l-4-4'],
    dispositivo: ['M4 5h16v11H4z', 'M2 19h20', 'M9 16v3', 'M15 16v3'],
    mais: ['M12 6h.01', 'M12 12h.01', 'M12 18h.01'],
    fechar: ['M6 6l12 12', 'M18 6L6 18'],
    enviar: ['M12 16V4', 'M7 9l5-5 5 5', 'M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3'],
    baixar: ['M12 4v12', 'M7 11l5 5 5-5', 'M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3'],
    renomear: ['M4 20h4L19 9l-4-4L4 16z', 'M13 7l4 4'],
    mover: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M10 13h6', 'M13 10l3 3-3 3'],
    restaurar: ['M4 12a8 8 0 1 0 2.3-5.6', 'M4 4v4h4'],
    info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 11v5', 'M12 8h.01'],
    menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
    link: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
    esq: ['M15 5l-7 7 7 7'],
    dir: ['M9 5l7 7-7 7'],
    pausar: ['M8 5v14', 'M16 5v14'],
    retomar: ['M7 4l13 8-13 8z'],
    sair: ['M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4', 'M10 16l-4-4 4-4', 'M6 12h11'],
    cadeado: ['M6 11h12v9H6z', 'M8 11V8a4 4 0 0 1 8 0v3'],
    copiar: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
    versoes: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
    colar: ['M9 4h6v3H9z', 'M15 5h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h3'],
    recortar: ['M6 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M18 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M8.1 15.4L18 4', 'M15.9 15.4L6 4'],
    'novo-arquivo': ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M12 11v6', 'M9 14h6'],
    olho: ['M10 12a2 2 0 1 0 4 0a2 2 0 0 0-4 0', 'M21 12c-2.4 4-5.4 6-9 6s-6.6-2-9-6c2.4-4 5.4-6 9-6s6.6 2 9 6'],
    interagir: ['M9 11l3 3l8-8', 'M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9'],
    colunas: ['M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', 'M12 4v16'],
    maximizar: ['M4 8V6a2 2 0 0 1 2-2h2', 'M4 16v2a2 2 0 0 0 2 2h2', 'M16 4h2a2 2 0 0 1 2 2v2', 'M16 20h2a2 2 0 0 0 2-2v-2'],
    'restaurar-janela': ['M15 19v-2a2 2 0 0 1 2-2h2', 'M15 5v2a2 2 0 0 0 2 2h2', 'M5 15h2a2 2 0 0 1 2 2v2', 'M5 9h2a2 2 0 0 0 2-2V5'],
    salvar: ['M6 4h10l4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2', 'M12 14a2 2 0 1 0 0 4a2 2 0 0 0 0-4', 'M14 4v4H8V4'],
    grade: ['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M4 14h6v6H4z', 'M14 14h6v6h-6z'],
    lista: ['M8 6h12', 'M8 12h12', 'M8 18h12', 'M4 6h.01', 'M4 12h.01', 'M4 18h.01'],
    ok: ['M5 12l5 5 9-10'],
    recarregar: ['M20 12a8 8 0 1 1-2.3-5.6', 'M20 4v4h-4'],
  } satisfies Record<string, string[]>;
  export type NomeIcone = keyof typeof D;
</script>

<script lang="ts">
  let { nome, tam, classe = '' }: { nome: NomeIcone; tam?: 'p' | 'g'; classe?: string } = $props();
</script>

<svg class="ic ic-{nome} {tam ?? ''} {classe}" viewBox="0 0 24 24" aria-hidden="true">
  {#each D[nome] as d (d)}<path {d} />{/each}
</svg>
