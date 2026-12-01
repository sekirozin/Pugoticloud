# Obsoleto

Estes patches corrigiam o bundle minificado publicado, de quando o fonte do front não estava no repositório. Desde 01/12/2026 o front é compilado a partir de `fonte/web/src` (ver `docs/web.md`), que já inclui o progresso por lote (`envios01`) e a interface de compartilhamento (`compartilhar01`).

**Não aplique estes patches** em um `dist` gerado por `npm run build`. Eles ficam aqui só como histórico, até a remoção ser aprovada.
