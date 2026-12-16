export type Pasta = { id: string; nome: string };
export type Config = {
  servidor: string;
  perfil: { nome: string; login: string; raizId: string; avatar?: string | null; administrador?: boolean };
  selecao: null | { pastaLocal: string; tudo: boolean; pastas: string[]; sobDemanda?: boolean };
};
export type Login = { id: string; codigo: string; expiraEm: number; intervalo: number; link?: string };
/** Item da Atividade (sync.rs: Evento). */
export type Evento = { tipo: string; caminho: string; texto: string; quando: number };
export type Sync = {
  fase: string; item: string; bytes: number; total: number; ultima: number; atividade: Evento[]; erro: string | null;
  pausado: boolean; configurado: boolean; feitos: number; itens: number;
  /** Mesmo resumo da bandeja. */
  icone: string; titulo: string; detalhe: string;
  sobDemandaDisponivel?: boolean;
  sobDemandaAtivo?: boolean;
  sobDemandaModo?: string | null;
  sobDemandaErro?: string | null;
};
export type InfoAtualizacao = {
  versaoAtual: string;
  disponivel: boolean;
  versao: string | null;
  rotulo: string | null;
  notas: string | null;
  arquivo: string | null;
  tamanho: number;
  sha256: string | null;
  downloadUrl: string | null;
  baixadoEm: string | null;
  pronto: boolean;
};
