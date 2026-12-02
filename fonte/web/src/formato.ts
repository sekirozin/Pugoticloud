// Formatação pura (sem DOM): tamanhos, datas e tempos em pt-BR.

const UNIDADES = ['B', 'KB', 'MB', 'GB', 'TB'];

/** Tamanho legível em base 1024: 0 B, 512 B, 1,5 KB, 12 MB… */
export function bytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  let i = 0;
  while (n >= 1024 && i < UNIDADES.length - 1) { n /= 1024; i++; }
  const casas = i === 0 || n >= 100 ? 0 : n >= 10 ? 1 : 1;
  const t = n.toFixed(casas).replace(/\.0$/, '').replace('.', ',');
  return `${t} ${UNIDADES[i]}`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Duração aproximada: "N s", "N min" ou "XhYY". */
export function tempo(s: number): string {
  s = Math.max(1, Math.round(s));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)}h${pad2(m % 60)}`;
}

/** Data curta: hoje → "14:05"; este ano → "3 de dez."; senão "03/12/2025". */
export function data(ms: number, agora = Date.now()): string {
  const d = new Date(ms);
  const h = new Date(agora);
  if (d.toDateString() === h.toDateString()) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.getFullYear() === h.getFullYear()) return d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' });
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

const relTempo = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
const dataLonga = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });

/** Data relativa como na versão em produção: "agora", "há 5 minutos", "há 16 horas", "ontem", "há 4 dias";
 *  a partir de uma semana, a data ("24 de nov. de 2026"). */
export function relativo(ms: number, agora = Date.now()): string {
  const s = (agora - ms) / 1000;
  if (s < 60) return 'agora';
  if (s < 3600) return relTempo.format(-Math.floor(s / 60), 'minute');
  if (s < 86400) return relTempo.format(-Math.floor(s / 3600), 'hour');
  if (s < 604800) return relTempo.format(-Math.floor(s / 86400), 'day');
  return dataLonga.format(ms);
}

/** Data e hora completas (para detalhes e versões). */
export function dataHora(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Plural simples: plural(2, 'arquivo') → "2 arquivos". */
export function plural(n: number, palavra: string, pl = palavra + 's'): string {
  return `${n} ${n === 1 ? palavra : pl}`;
}

/** Tipo visual de um arquivo pelo mime/extensão, para ícone e prévia. */
export type Genero = 'pasta' | 'imagem' | 'video' | 'audio' | 'pdf' | 'planilha' | 'documento' | 'texto' | 'arquivo';
export function genero(no: { tipo: string; nome: string; mime: string | null }): Genero {
  if (no.tipo === 'pasta') return 'pasta';
  const m = no.mime ?? '';
  const ext = no.nome.includes('.') ? no.nome.split('.').pop()!.toLowerCase() : '';
  if (m.startsWith('image/') || /^(png|jpe?g|gif|webp|avif|svg|bmp)$/.test(ext)) return 'imagem';
  if (m.startsWith('video/') || /^(mp4|webm|mkv|mov)$/.test(ext)) return 'video';
  if (m.startsWith('audio/') || /^(mp3|ogg|wav|flac|m4a|opus)$/.test(ext)) return 'audio';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (/^(xlsx|xlsm|xlsb|xls|ods|fods)$/.test(ext) || m.includes('spreadsheet') || m === 'application/vnd.ms-excel') return 'planilha';
  if (/^(docx|docm|dotx|doc|odt|rtf)$/.test(ext) || m.includes('wordprocessing') || m === 'application/msword') return 'documento';
  if (m.startsWith('text/') || /^(txt|md|json|csv|log|ts|js|py|rs|toml|ya?ml|ini|sh)$/.test(ext)) return 'texto';
  return 'arquivo';
}

/** Valida nome de item como o servidor espera (sem barra, não vazio, não "." nem ".."). */
export function nomeInvalido(nome: string): string | null {
  const n = nome.trim();
  if (!n) return 'Informe um nome';
  if (n === '.' || n === '..') return 'Nome inválido';
  if (/[\/\\\0]/.test(n)) return 'O nome não pode ter / nem \\';
  if (n.length > 255) return 'Nome muito longo';
  return null;
}
