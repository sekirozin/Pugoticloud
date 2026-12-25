import { test, expect } from "@playwright/test";

test("autorização real da API pelo navegador, com Auth simulado e repetição da consulta", async ({
  page,
  request,
}) => {
  const erros: string[] = [];
  let urlLogin = "";
  page.on("pageerror", (e) => erros.push(e.message));
  page.on("request", (r) => { if (r.url().startsWith("http://127.0.0.1:3198/auth?")) urlLogin = r.url(); });
  const url = "http://127.0.0.1:3197";
  const headers = { "x-pugoti": "1" };
  const inicio = await request.post(url + "/api/desktop/autorizacoes", {
    headers,
    data: { nome: "PC de teste" },
  });
  expect(inicio.ok()).toBeTruthy();
  const a = await inicio.json();
  await page.goto(url + "/desktop/autorizar/" + a.id);
  await page.getByRole("link", { name: "Entrar com Pugotilab Auth" }).click();
  expect(new URL(urlLogin).searchParams.get("prompt")).toBe("login");
  await expect(page.getByText("PC de teste", { exact: true })).toBeVisible();
  await page.getByLabel("Digite o código que aparece no app").fill(a.codigo);
  await page.getByRole("button", { name: "Autorizar computador" }).click();
  await expect(page.getByRole("status")).toContainText("Computador autorizado");
  const r = await request.post(url + "/api/desktop/consultar", {
    headers,
    data: { segredo: a.segredo },
  });
  const cred = await r.json();
  expect(cred.estado).toBe("autorizado");
  const eu = await request.get(url + "/api/eu", {
    headers: { authorization: `Bearer ${cred.token}` },
  });
  expect((await eu.json()).login).toBe("teste");
  expect(erros).toEqual([]);
});

test("assistente rápido conecta, escolhe pastas e mostra conclusão via IPC simulado", async ({
  page,
}) => {
  const erros: string[] = [];
  page.on("pageerror", (e) => erros.push(e.message));
  await page.addInitScript(() => {
    const w = window as any;
    w.isTauri = true;
    let autorizado = false;
    const perfil = { nome: "Conta de teste", login: "teste", raizId: "raiz", avatar: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E", administrador: true };
    let config = {
      servidor: "https://cloud.example/",
      perfil,
      selecao: null as any,
    };
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: any = {}) => {
        switch (cmd) {
          case "carregar_conexao":
            return JSON.parse(
              sessionStorage.getItem("fixture-config") || "null",
            );
          case "descobrir_servidor":
            if (args.endereco !== "https://cloud.example")
              throw "Servidor incompatível";
            return "https://cloud.example/";
          case "iniciar_login":
            return {
              id: "teste",
              codigo: "ABCD1234",
              intervalo: 0.01,
              expiraEm: Date.now() + 60000,
            };
          case "abrir_login":
            autorizado = true;
            return;
          case "consultar_login":
            return autorizado
              ? { estado: "autorizado", config }
              : { estado: "pendente" };
          case "listar_pastas":
            return {
              itens: [
                { id: "docs", nome: "Documentos" },
                { id: "fotos", nome: "Fotos" },
              ],
              proximo: null,
            };
          case "pasta_local_padrao":
            return "/home/teste/Pugoticloud";
          case "plugin:dialog|open":
            return "/tmp/Pugoticloud";
          case "salvar_selecao":
            config.selecao = args.selecao;
            sessionStorage.setItem("fixture-config", JSON.stringify(config));
            return config;
          case "cancelar_login":
            return;
          case "status_sync":
            return {
              fase: "ocioso",
              icone: "",
              titulo: "Tudo sincronizado",
              detalhe: "",
              pausado: false,
              itens: 0,
              feitos: 0,
              atividade: [],
              sobDemandaDisponivel: false,
              sobDemandaAtivo: false,
              sobDemandaErro: null,
            };
          case "inicio_automatico":
            return null;
          case "verificar_atualizacao":
            return { disponivel: false, pronto: false, versaoAtual: "0.5.0" };
          default:
            throw new Error("Comando inesperado: " + cmd);
        }
      },
    };
  });
  await page.goto("/");
  await page.getByText("Outro servidor").click();
  await page
    .getByLabel("Endereço do servidor")
    .fill("https://invalido.example");
  await page.getByRole("button", { name: "Entrar com a conta Pugotilab" }).click();
  await expect(page.getByRole("alert")).toContainText("Servidor incompatível");
  await page.getByLabel("Endereço do servidor").fill("https://cloud.example");
  await page.getByRole("button", { name: "Entrar com a conta Pugotilab" }).click();
  await expect(
    page.getByRole("heading", { name: "Escolha o que sincronizar" }),
  ).toBeVisible();
  await expect(page.getByText("/home/teste/Pugoticloud")).toBeVisible();
  await page.getByRole("button", { name: "Alterar…" }).click();
  await page.getByRole("radio", { name: /Só algumas pastas/ }).check();
  await page.getByRole("checkbox", { name: "Documentos" }).check();
  await page.getByRole("button", { name: "Começar a sincronizar" }).click();
  await expect(page.locator(".topo .conta strong")).toHaveText("Conta de teste");
  await expect(page.locator(".topo .conta .avatar img")).toHaveAttribute("src", /data:image\/svg\+xml/);
  await page.reload();
  await expect(page.locator(".topo .conta strong")).toHaveText("Conta de teste");
  await page.screenshot({ path: "test-results/dashboard.png", fullPage: true });
  await page.getByRole("button", { name: "Mais opções" }).click();
  await page.getByRole("menuitem", { name: "Configurações" }).click();
  await expect(page.getByRole("heading", { name: "Configurações" })).toBeVisible();
  await expect(page.locator(".item-config.conta .selo")).toHaveText("admin");
  await expect(
    page.getByText("/tmp/Pugoticloud", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Alterar…" }).click();
  await expect(page.getByRole("heading", { name: "Pastas sincronizadas" })).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Documentos" }),
  ).toBeChecked();
  await expect(
    page.getByText("/tmp/Pugoticloud", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/pastas.png", fullPage: true });
  expect(erros).toEqual([]);
});
