package com.pugotilab.cloud.motor

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.io.InputStream
import java.net.SocketTimeoutException
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Cliente da API do Pugoticloud (mesmas regras do app desktop): só HTTPS (HTTP apenas em endereço local de
 * desenvolvimento), sem seguir redirecionamentos, cabeçalho x-pugoti em toda chamada e token no Authorization.
 */
class Servidor(endereco: String, agente: String = "Pugoticloud-Android", hostsLocais: Set<String> = setOf("localhost", "127.0.0.1")) {
    val url: HttpUrl = normalizar(endereco, hostsLocais)
    val http: OkHttpClient = OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        // O servidor com disco ocupado leva mais de 1 min em consultas grandes.
        .readTimeout(120, TimeUnit.SECONDS).writeTimeout(120, TimeUnit.SECONDS)
        .addInterceptor { c -> c.proceed(c.request().newBuilder().header("User-Agent", agente).build()) }
        .build()

    companion object {
        private val TIPO_JSON = "application/json".toMediaType()
        private val TIPO_BLOCO = "application/octet-stream".toMediaType()

        fun normalizar(endereco: String, hostsLocais: Set<String>): HttpUrl {
            val e = endereco.trim()
            if (e.isEmpty()) throw ErroPugoti("Informe o endereço do servidor")
            val u = (if ("://" in e) e else "https://$e").toHttpUrlOrNull() ?: throw ErroPugoti("Endereço de servidor inválido")
            if (u.scheme != "https" && !(u.scheme == "http" && u.host in hostsLocais)) {
                throw ErroPugoti("Use HTTPS. HTTP só é permitido em endereço local de desenvolvimento")
            }
            if (u.username.isNotEmpty() || u.password.isNotEmpty() || u.query != null || u.fragment != null || u.encodedPath != "/") {
                throw ErroPugoti("Informe apenas o endereço do servidor, sem caminho, senha ou parâmetros")
            }
            return u
        }

        fun uuid(s: String?, oQue: String = "Identificador"): String {
            try { UUID.fromString(s) } catch (_: Exception) { throw ErroPugoti("$oQue inválido") }
            return s!!
        }
    }

    fun endereco(caminho: String): HttpUrl {
        val u = url.resolve(caminho) ?: throw ErroPugoti("Caminho inválido")
        if (u.scheme != url.scheme || u.host != url.host || u.port != url.port) throw ErroPugoti("Origem inesperada")
        return u
    }

    private fun requisicao(caminho: String, token: String?): Request.Builder {
        val b = Request.Builder().url(endereco(caminho)).header("x-pugoti", "1")
        if (token != null) b.header("Authorization", "Bearer $token")
        return b
    }

    fun executar(r: Request): Response = try {
        http.newCall(r).execute()
    } catch (e: SocketTimeoutException) {
        throw ErroPugoti("O servidor demorou para responder (timed out). Tente novamente")
    } catch (e: IOException) {
        throw ErroPugoti("Sem conexão com o servidor: ${e.message ?: "falha de rede"}")
    }

    private fun falha(r: Response, texto: String): ErroPugoti {
        if (r.code == 401) return ErroPugoti("HTTP 401: Sessão expirada ou aparelho desconectado. Entre novamente")
        val msg = try { JSON.parseToJsonElement(texto).jsonObject["mensagem"]?.jsonPrimitive?.contentOrNull } catch (_: Exception) { null }
        return ErroPugoti("HTTP ${r.code}: ${msg?.take(240) ?: "Servidor retornou HTTP ${r.code}"}")
    }

    /** Chamada JSON. Resposta limitada a 2 MiB (as listas grandes são paginadas). */
    fun api(metodo: String, caminho: String, token: String? = null, corpo: JsonElement? = null): JsonElement {
        val b = requisicao(caminho, token)
        val body = corpo?.toString()?.toRequestBody(TIPO_JSON) ?: if (metodo == "GET") null else "{}".toRequestBody(TIPO_JSON)
        executar(b.method(metodo, body).build()).use { r ->
            if (r.isRedirect) throw ErroPugoti("O endereço redireciona. Informe o endereço final do Pugoticloud")
            val corpoResp = r.body ?: throw ErroPugoti("Resposta vazia")
            if (corpoResp.contentLength() > 2 * 1024 * 1024) throw ErroPugoti("Resposta do servidor excedeu o limite")
            val texto = try { corpoResp.string() } catch (e: IOException) { throw ErroPugoti("Resposta interrompida (conexão)") }
            if (!r.isSuccessful) throw falha(r, texto)
            return try { JSON.parseToJsonElement(texto) } catch (_: Exception) { throw ErroPugoti("O servidor respondeu em um formato incompatível") }
        }
    }

    inline fun <reified T> obter(metodo: String, caminho: String, token: String? = null, corpo: JsonElement? = null): T =
        JSON.decodeFromJsonElement(api(metodo, caminho, token, corpo))

    // ---------- conta ----------

    /** [exigirLogin] falso só para servidor local de desenvolvimento (login de teste, sem Pugotilab Auth). */
    fun descobrir(exigirLogin: Boolean = true) {
        val d = api("GET", "/api/desktop/config").jsonObject
        if (d["produto"]?.jsonPrimitive?.contentOrNull != "pugoticloud" || d["protocolo"]?.toString() != "1") {
            throw ErroPugoti("Servidor incompatível com esta versão do app")
        }
        if (exigirLogin && d["loginPugotilab"]?.toString() != "true") throw ErroPugoti("Este servidor ainda não configurou o Pugotilab Auth")
    }

    fun iniciarLogin(nome: String): Autorizacao {
        val a: Autorizacao = obter("POST", "/api/desktop/autorizacoes", corpo = buildJsonObject { put("nome", nome) })
        uuid(a.id, "Autorização")
        return a
    }

    fun paginaDeAutorizacao(a: Autorizacao) = endereco("/desktop/autorizar/${a.id}").toString()

    /** estado: pendente, autorizado, negado, expirado. Com "autorizado", vem o token. */
    fun consultarLogin(a: Autorizacao): Pair<String, String?> {
        val r = api("POST", "/api/desktop/consultar", corpo = buildJsonObject { put("segredo", a.segredo) }).jsonObject
        return (r["estado"]?.jsonPrimitive?.contentOrNull ?: "") to r["token"]?.jsonPrimitive?.contentOrNull
    }

    fun perfil(token: String): Perfil = obter("GET", "/api/eu", token)

    // ---------- navegação ----------

    fun listar(token: String, pastaId: String, cursor: String? = null): Pagina {
        uuid(pastaId, "Pasta")
        val q = if (cursor != null) "&cursor=" + java.net.URLEncoder.encode(cursor, "UTF-8") else ""
        return obter("GET", "/api/nos/$pastaId/itens?limite=200$q", token)
    }

    fun criarPasta(token: String, paiId: String, nome: String): No =
        obter("POST", "/api/nos/${uuid(paiId, "Pasta")}/pastas", token, buildJsonObject { put("nome", nome) })

    fun excluir(token: String, ids: List<String>) {
        api("POST", "/api/excluir", token, kotlinx.serialization.json.JsonObject(mapOf("ids" to kotlinx.serialization.json.JsonArray(ids.map { kotlinx.serialization.json.JsonPrimitive(uuid(it)) }))))
    }

    /** Conteúdo de um arquivo (versão atual ou a pedida), em stream. Quem chama fecha a resposta. */
    fun abrirConteudo(token: String, id: String, versao: String? = null, faixa: LongRange? = null): Response {
        val u = endereco("/api/nos/${uuid(id)}/conteudo").newBuilder()
        if (versao != null) u.addQueryParameter("versao", uuid(versao, "Versão"))
        val b = Request.Builder().url(u.build()).header("x-pugoti", "1").header("Authorization", "Bearer $token")
        if (faixa != null) b.header("Range", "bytes=${faixa.first}-${faixa.last}")
        val r = executar(b.build())
        if (!r.isSuccessful) { val t = r.body?.string() ?: ""; r.close(); throw falha(r, t) }
        return r
    }

    // ---------- envio ----------

    fun enviarBloco(token: String, envio: String, ordem: Int, dados: ByteArray, n: Int): Int {
        val r = Request.Builder().url(endereco("/api/envios/${uuid(envio, "Envio")}/blocos/$ordem"))
            .header("x-pugoti", "1").header("Authorization", "Bearer $token")
            .put(dados.toRequestBody(TIPO_BLOCO, 0, n)).build()
        executar(r).use { return it.code }
    }

    /**
     * Envia um arquivo avulso (botão Enviar, Compartilhar): calcula os blocos, manda só os que o servidor não
     * tem e conclui. Nome repetido vira cópia "(conflito Android data)" no servidor; nada é sobrescrito.
     * [abrir] é chamado duas vezes (cálculo e envio).
     */
    fun enviarAvulso(token: String, paiId: String, nome: String, abrir: () -> InputStream, progresso: (Long, Long) -> Unit = { _, _ -> }): No {
        val c = abrir().use { lerBlocos(it) }
        val r = api("POST", "/api/envios", token, JSON.encodeToJsonElement(EnvioNovo.serializer(), EnvioNovo(uuid(paiId, "Pasta"), nome, c.tamanho, c.blocos, null, true))).jsonObject
        val envio = r["envioId"]?.jsonPrimitive?.contentOrNull ?: throw ErroPugoti("Envio sem ID")
        val faltam = r["faltam"]?.let { JSON.decodeFromJsonElement<List<Int>>(it) }?.toSet()
        var enviados = 0L
        abrir().use { entrada ->
            val buf = ByteArray(BLOCO)
            c.blocos.forEachIndexed { i, b ->
                val n = lerTudo(entrada, buf, b.tamanho)
                if (n != b.tamanho || sha256(buf, n) != b.sha256) throw ErroPugoti("O arquivo mudou durante o envio: $nome")
                if (faltam == null || i in faltam) {
                    val code = enviarBloco(token, envio, i, buf, n)
                    if (code !in 200..299) throw ErroPugoti("HTTP $code ao enviar $nome")
                }
                enviados += n; progresso(enviados, c.tamanho)
            }
        }
        val fim = api("POST", "/api/envios/$envio/concluir", token, buildJsonObject { put("aparelho", "Android") }).jsonObject
        return JSON.decodeFromJsonElement(fim["no"] ?: throw ErroPugoti("Resposta de envio incompleta"))
    }
}

@kotlinx.serialization.Serializable
data class EnvioNovo(val paiId: String, val nome: String, val tamanho: Long, val blocos: List<Bloco>, val versaoBase: String?, val exclusivo: Boolean)

/** Lê até [n] bytes (menos só no fim do arquivo). */
fun lerTudo(e: InputStream, buf: ByteArray, n: Int): Int {
    var lidos = 0
    while (lidos < n) { val l = e.read(buf, lidos, n - lidos); if (l < 0) break; lidos += l }
    return lidos
}

/** Divide em blocos de 4 MiB com sha256 (mesmo formato do servidor). */
fun lerBlocos(e: InputStream, continuar: () -> Unit = {}): Conteudo {
    val buf = ByteArray(BLOCO)
    val blocos = ArrayList<Bloco>()
    var total = 0L
    while (true) {
        continuar()
        val n = lerTudo(e, buf, BLOCO)
        if (n == 0) break
        blocos.add(Bloco(sha256(buf, n), n)); total += n
        if (n < BLOCO) break
    }
    return Conteudo(blocos, total)
}

/** JsonObject de conveniência para quem só precisa de um campo. */
fun JsonElement.texto(campo: String): String? = (this as? JsonObject)?.get(campo)?.jsonPrimitive?.contentOrNull
