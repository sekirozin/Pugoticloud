// Tipo do arquivo pela extensão. Serve só para ícones e prévia; o download sempre sai como anexo.
const TIPOS: Record<string, string> = {
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', pdf: 'application/pdf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  heic: 'image/heic', svg: 'image/svg+xml', mp4: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', mov: 'video/quicktime',
  mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4',
  zip: 'application/zip', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar', gz: 'application/gzip', tar: 'application/x-tar',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', epub: 'application/epub+zip', cbz: 'application/vnd.comicbook+zip', apk: 'application/vnd.android.package-archive',
};

export function mimeDoNome(nome: string): string {
  const ponto = nome.lastIndexOf('.');
  if (ponto < 0) return 'application/octet-stream';
  return TIPOS[nome.slice(ponto + 1).toLowerCase()] ?? 'application/octet-stream';
}

/** Tipos seguros para exibir inline no navegador (nada que execute script: sem HTML/SVG). */
export function exibivelInline(mime: string | null): boolean {
  return !!mime && /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm)|audio\/|application\/pdf|text\/plain)/.test(mime);
}
