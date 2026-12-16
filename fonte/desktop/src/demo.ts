// Dados de exemplo para revisar a janela no navegador (?demo). Não é usado no aplicativo.
import type { Config, Evento, Sync } from './tipos';

export const DEMO_CONFIG: Config = {
  servidor: 'https://cloud.exemplo.com/',
  perfil: { nome: 'Ana Souza', login: 'ana', raizId: 'raiz', avatar: null, administrador: true },
  selecao: { pastaLocal: '/home/ana/Pugoticloud', tudo: true, pastas: [] },
};

const agora = () => Math.floor(Date.now() / 1000);
const ev = (tipo: string, caminho: string, texto: string, atras: number): Evento => ({ tipo, caminho, texto, quando: agora() - atras });
const modo = new URLSearchParams(location.search).get('demo') || 'sincronizando';

export function demoSync(): Sync {
  const atividade = [
    ev('enviado', 'Documentos/Contratos/aluguel-2026.pdf', 'Enviado', 20),
    ev('enviado', 'Fotos/Viagem/praia-001.jpg', 'Enviado', 50),
    ev('baixado', 'Planilhas/orcamento.xlsx', 'Baixado', 240),
    ev('conflito', 'Notas/ideias.md', 'Editado nos dois lados; a outra versão foi guardada como ideias (conflito Notebook 2026-12-02).md', 900),
    ev('excluido', 'Temporários/rascunho.txt', 'Apagado aqui; movido para a lixeira da nuvem', 3600),
    ev('aviso', '', '92 pasta(s) geradas por ferramentas de programação não são sincronizadas (node_modules, build do Gradle, target…)', 4000),
    ev('enviado', 'Músicas/Álbum/faixa 01.flac', 'Enviado', 7200),
    ev('ignorado', 'Projetos/app/aux', 'Nome não permitido neste computador; fica só na nuvem', 300),
    ev('falha', 'Vídeos/aniversário.mkv', 'Não foi possível ler; tenta de novo no próximo ciclo (arquivo em uso)', 120),
  ];
  const base = { fase: 'enviando', item: 'Fotos/Viagem/praia-002.jpg', bytes: 0, total: 0, ultima: agora() - 600, atividade, erro: null, pausado: false, configurado: true, feitos: 6796, itens: 7671, sobDemandaDisponivel: false, sobDemandaAtivo: false, sobDemandaModo: null, sobDemandaErro: null };
  if (modo === 'em-dia') return { ...base, fase: 'sincronizado', icone: 'em-dia', titulo: 'Arquivos em dia', detalhe: 'Última sincronização: há 10 minutos' };
  if (modo === 'pausado') return { ...base, pausado: true, icone: 'pausado', titulo: 'Sincronização pausada', detalhe: 'Última sincronização: há 10 minutos' };
  if (modo === 'offline') return { ...base, fase: 'erro', icone: 'offline', titulo: 'Sem conexão com o servidor', detalhe: 'Tentando de novo em instantes.' };
  if (modo === 'vazio') return { ...base, atividade: [], fase: 'sincronizado', icone: 'em-dia', titulo: 'Arquivos em dia', detalhe: 'Última sincronização: agora' };
  return { ...base, icone: 'sincronizando', titulo: 'Sincronizando — 88%', detalhe: '6.796 de 7.671 itens conferidos\nEnviando: praia-002.jpg' };
}
