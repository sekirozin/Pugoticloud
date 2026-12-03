package com.pugotilab.cloud.motor

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.io.File
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Mesmos cenários do teste de integração do desktop, contra o servidor real (server/test/desktop-fixture.ts). */
class MotorTest {
    private val tmp: File = Files.createTempDirectory("pugoticloud-motor").toFile()
    private val processo: Process
    private val url: String
    private val token: String
    private val raizId: String

    init {
        val fixture = System.getenv("PUGOTICLOUD_FIXTURE") ?: error("PUGOTICLOUD_FIXTURE não definido")
        processo = ProcessBuilder("node", "--disable-warning=ExperimentalWarning", fixture, tmp.path)
            .redirectError(ProcessBuilder.Redirect.INHERIT).start()
        val linha = processo.inputStream.bufferedReader().readLine() ?: error("Servidor de teste não iniciou")
        val j = JSON.parseToJsonElement(linha).jsonObject
        url = j["url"]!!.jsonPrimitive.content; token = j["token"]!!.jsonPrimitive.content; raizId = j["raizId"]!!.jsonPrimitive.content
    }

    @AfterTest fun fim() { processo.destroy(); tmp.deleteRecursively() }

    private val servidor by lazy { Servidor(url) }
    private val bancos = HashMap<String, Banco>()
    private fun motor(nome: String): Motor {
        val pasta = File(tmp, nome).apply { mkdirs() }
        return Motor(bancos.getOrPut(nome) { BancoMemoria() }, pasta, servidor, token, raizId, listOf(raizId), Painel())
    }
    private fun nomesNaNuvem(): List<String> = servidor.api("GET", "/api/desktop/inventario", token).jsonObject["itens"]!!.jsonArray
        .map { it.jsonObject["nome"]!!.jsonPrimitive.content }

    @Test fun nomes() {
        assertFalse(nomeValido(" .Destination}}")); assertFalse(nomeValido("a ")); assertFalse(nomeValido("CON")); assertTrue(nomeValido("a b.txt"))
        val tem = setOf("Proj/build.gradle", "Rs/Cargo.toml")
        assertTrue(gerada("x/node_modules/a.js") { it in tem }); assertTrue(gerada("Proj/build/out.json") { it in tem })
        assertFalse(gerada("Docs/build/plano.pdf") { it in tem }); assertFalse(gerada("Proj/build.gradle") { it in tem })
    }

    @Test fun doisAparelhosConflitoExclusaoRetomadaEBytes() = runBlocking {
        var a = motor("a"); val b = motor("b"); val pa = File(tmp, "a"); val pb = File(tmp, "b")
        File(pa, "Documentos").mkdirs()
        val dados = ByteArray(4 * 1024 * 1024 + 123) { (it % 251).toByte() }
        File(pa, "Documentos/grande.bin").writeBytes(dados); File(pa, "vazio").writeBytes(ByteArray(0)); File(pa, "texto.txt").writeText("inicial")
        a.ciclo(); b.ciclo()
        assertContentEquals(dados, File(pb, "Documentos/grande.bin").readBytes()); assertEquals(0, File(pb, "vazio").length())

        // Edição nos dois lados: as duas versões sobrevivem.
        File(pa, "texto.txt").writeText("edição A"); File(pb, "texto.txt").writeText("edição B")
        a.ciclo(); b.ciclo(); a.ciclo(); b.ciclo()
        val textos = pa.listFiles()!!.filter { it.isFile }.map { it.readText() }
        assertTrue("edição A" in textos && "edição B" in textos, textos.toString())

        // Exclusão local vai para a lixeira da nuvem e chega no outro aparelho.
        File(pa, "vazio").delete(); a.ciclo(); b.ciclo()
        assertFalse(File(pb, "vazio").exists()); assertTrue(File(pb, ".pugoticloud-lixeira").isDirectory)

        // Resposta de conclusão perdida: reiniciar e repetir não cria versões extras.
        servidor.api("POST", "/__test/falhar", corpo = buildJsonObject { })
        File(pa, "retomavel.txt").writeText("persistente")
        assertFailsWith<ErroPugoti> { a.ciclo() }
        val antes = servidor.api("GET", "/__test/versoes").toString()
        a = motor("a"); a.ciclo()
        assertEquals(antes, servidor.api("GET", "/__test/versoes").toString())
        b.ciclo(); assertEquals("persistente", File(pb, "retomavel.txt").readText())

        // Renomeação preserva os bytes.
        assertTrue(File(pa, "Documentos").renameTo(File(pa, "Renomeada")))
        a.ciclo(); b.ciclo()
        assertContentEquals(dados, File(pb, "Renomeada/grande.bin").readBytes()); assertFalse(File(pb, "Documentos").exists())

        // Pasta para a lixeira pela web e restaurada.
        val pasta = servidor.api("GET", "/api/desktop/inventario", token).jsonObject["itens"]!!.jsonArray
            .first { it.jsonObject["nome"]!!.jsonPrimitive.content == "Renomeada" }.jsonObject["id"]!!.jsonPrimitive.content
        servidor.excluir(token, listOf(pasta)); a.ciclo(); b.ciclo()
        assertFalse(File(pb, "Renomeada/grande.bin").exists()); assertFalse(File(pa, "Renomeada/grande.bin").exists())
        servidor.api("POST", "/api/lixeira/restaurar", token, kotlinx.serialization.json.JsonObject(mapOf("ids" to kotlinx.serialization.json.JsonArray(listOf(kotlinx.serialization.json.JsonPrimitive(pasta))))))
        a.ciclo(); b.ciclo()
        assertContentEquals(dados, File(pb, "Renomeada/grande.bin").readBytes()); assertContentEquals(dados, File(pa, "Renomeada/grande.bin").readBytes())

        // Envios paralelos para a mesma pasta nova: uma pasta só, sem cópias.
        File(pa, "Nova/Sub").mkdirs(); repeat(20) { File(pa, "Nova/Sub/f$it.txt").writeText("conteúdo $it") }
        a.ciclo(); b.ciclo()
        repeat(20) { assertEquals("conteúdo $it", File(pb, "Nova/Sub/f$it.txt").readText()) }
        var nomes = nomesNaNuvem()
        assertEquals(1, nomes.count { it == "Nova" }); assertEquals(1, nomes.count { it == "Sub" })
        assertEquals(20, nomes.count { it.startsWith("f") && it.endsWith(".txt") && "conflito" !in it })

        // Pastas geradas não sobem; as que já estão na nuvem não descem nem são apagadas.
        File(pa, "Proj/node_modules/lib").mkdirs(); File(pa, "Proj/package.json").writeText("{}"); File(pa, "Proj/node_modules/lib/index.js").writeText("x")
        File(pa, "Proj/android/build/out").mkdirs(); File(pa, "Proj/android/build.gradle").writeText(""); File(pa, "Proj/android/build/out/gerado.json").writeText("{}")
        File(pa, "Docs/build").mkdirs(); File(pa, "Docs/build/plano.txt").writeText("meu")
        val velho = servidor.criarPasta(token, raizId, "node_modules")
        a.ciclo(); b.ciclo()
        nomes = nomesNaNuvem()
        assertTrue("package.json" in nomes && "build.gradle" in nomes && "plano.txt" in nomes, nomes.toString())
        assertFalse("index.js" in nomes || "gerado.json" in nomes, nomes.toString())
        assertTrue(servidor.api("GET", "/api/desktop/inventario", token).toString().contains(velho.id))
        assertFalse(File(pb, "node_modules").exists()); assertEquals("meu", File(pb, "Docs/build/plano.txt").readText())

        // Envio avulso (botão Enviar / Compartilhar): nome repetido vira cópia, nada é sobrescrito.
        val conteudo = ByteArray(5 * 1024 * 1024) { (it % 7).toByte() }
        val n1 = servidor.enviarAvulso(token, raizId, "foto.jpg", { conteudo.inputStream() })
        val n2 = servidor.enviarAvulso(token, raizId, "foto.jpg", { conteudo.inputStream() })
        assertEquals("foto.jpg", n1.nome); assertTrue(n2.nome != "foto.jpg" && n2.nome.endsWith(".jpg"), n2.nome)
        b.ciclo(); assertContentEquals(conteudo, File(pb, "foto.jpg").readBytes())
        val pagina = servidor.listar(token, raizId)
        assertTrue(pagina.itens.any { it.nome == "foto.jpg" })
    }

    @Test fun selecaoDePastas() = runBlocking {
        val a = motor("a"); val pa = File(tmp, "a")
        File(pa, "Fotos").mkdirs(); File(pa, "Fotos/x.jpg").writeText("x"); File(pa, "Outros").mkdirs(); File(pa, "Outros/y.txt").writeText("y")
        a.ciclo()
        val fotos = servidor.listar(token, raizId).itens.first { it.nome == "Fotos" }
        val pb = File(tmp, "so-fotos").apply { mkdirs() }
        val b = Motor(BancoMemoria(), pb, servidor, token, raizId, listOf(fotos.id), Painel())
        b.ciclo()
        assertEquals("x", File(pb, "Fotos/x.jpg").readText()); assertFalse(File(pb, "Outros").exists())
    }

    @Test fun pastaLocalTrocadaNaoApagaNada() = runBlocking {
        val a = motor("a"); val pa = File(tmp, "a")
        File(pa, "importante.txt").writeText("1"); a.ciclo()
        File(pa, ".pugoticloud-raiz").delete()
        assertFailsWith<ErroPugoti> { motor("a").ciclo() }
        assertTrue("importante.txt" in nomesNaNuvem())
    }
}
