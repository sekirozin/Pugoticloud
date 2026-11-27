// Servidor isolado para o Chromium; o Auth simulado nunca participa da aplicação distribuída.
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { abrirDb } from "../../server/src/db.ts";
import { Armazem } from "../../server/src/blocos.ts";
import { Nuvem } from "../../server/src/nuvem.ts";
import { carregarChaves, novaChaveMestraHex } from "../../server/src/crypto.ts";
import { criarApp } from "../../server/src/app.ts";

const dir = mkdtempSync(join(tmpdir(), "pcl-browser-"));
const db = abrirDb(join(dir, "teste.db"));
const nuvem = new Nuvem(
  db,
  new Armazem(join(dir, "blocos")),
  carregarChaves({ hex: novaChaveMestraHex() }),
);
const usuario = nuvem.garantirUsuario("teste", "Conta de teste");
nuvem.criarPasta(usuario.id, nuvem.raiz(usuario.id).id, "Documentos");
const auth = createServer((req, res) => {
  if (req.url?.startsWith("/auth?")) {
    const destino = new URL(req.url, "http://127.0.0.1:3198").searchParams.get(
      "return",
    )!;
    if (!destino.startsWith("http://127.0.0.1:3197/desktop/autorizar/")) {
      res.writeHead(400).end();
      return;
    }
    res
      .writeHead(302, {
        location: destino,
        "set-cookie":
          "pugotilab_session=fixture; HttpOnly; SameSite=Lax; Path=/",
      })
      .end();
    return;
  }
  const autenticado = req.headers.cookie === "pugotilab_session=fixture";
  res.writeHead(autenticado ? 200 : 401, {
    "content-type": "application/json",
  });
  res.end(
    JSON.stringify({
      authenticated: autenticado,
      profile: { username: "teste", displayName: "Conta de teste" },
    }),
  );
});
await new Promise<void>((resolve) => auth.listen(3198, "127.0.0.1", resolve));
const app = await criarApp(nuvem, {
  porta: 3197,
  host: "127.0.0.1",
  dados: dir,
  arquivoChave: "",
  origem: "http://127.0.0.1:3197",
  loginDev: false,
  loginDevConteiner: false,
  web: join(dir, "sem-web"),
  producao: false,
  usuarios: ["teste"],
  administradores: ["teste"],
  urlPerfil: "http://127.0.0.1:3198/profile",
  urlLogin: "http://127.0.0.1:3198/auth",
  urlSair: "http://127.0.0.1:3198/logout",
});
await app.listen({ port: 3197, host: "127.0.0.1" });
let encerrando = false;
const sair = async () => {
  if (encerrando) return;
  encerrando = true;
  await app.close();
  auth.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGTERM", sair);
process.on("SIGINT", sair);
