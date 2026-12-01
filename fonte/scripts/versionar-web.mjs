import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// Executar depois de todos os patches. A mesma URL nunca identifica bytes novos.
export function versionarWeb(diretorio) {
  const raiz = resolve(diretorio);
  const index = resolve(raiz, 'index.html');
  const html = readFileSync(index, 'utf8').replace(
    /\b(src|href)=(['"])(\/[^'"\s]+)\2/g,
    (original, atributo, aspas, caminho) => {
      if (caminho.startsWith('//')) return original;
      const url = new URL(caminho, 'https://build.invalid');
      if (!/\.(js|css|svg|png|ico|webp)$/.test(url.pathname)) return original;
      const arquivo = resolve(raiz, '.' + decodeURIComponent(url.pathname));
      if (!arquivo.startsWith(raiz + sep)) throw new Error('Asset fora do dist');
      const hash = createHash('sha256').update(readFileSync(arquivo)).digest('hex');
      url.searchParams.set('v', hash);
      return `${atributo}=${aspas}${url.pathname}${url.search}${url.hash}${aspas}`;
    },
  );
  writeFileSync(index, html);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('Uso: node versionar-web.mjs <dist>');
  versionarWeb(process.argv[2]);
}
