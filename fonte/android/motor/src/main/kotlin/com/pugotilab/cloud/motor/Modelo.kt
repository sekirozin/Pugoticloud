package com.pugotilab.cloud.motor

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import java.security.MessageDigest

/** Mesmo formato JSON do servidor; campos desconhecidos são ignorados. */
val JSON = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = false }

/** Erro com mensagem para a pessoa; o texto também decide se o ciclo inteiro para (ver [erroGeral]). */
class ErroPugoti(mensagem: String) : RuntimeException(mensagem)

const val BLOCO = 4 * 1024 * 1024

fun sha256(b: ByteArray, n: Int = b.size): String {
    val d = MessageDigest.getInstance("SHA-256")
    d.update(b, 0, n)
    return d.digest().joinToString("") { "%02x".format(it) }
}

fun agora(): Long = System.currentTimeMillis() / 1000

@Serializable
data class No(
    val id: String,
    val paiId: String? = null,
    val nome: String,
    val tipo: String,
    val tamanho: Long = 0,
    val versaoId: String? = null,
    /** sha256 da versão como o servidor calcula; só vem no inventário e no feed. */
    val sha256: String? = null,
    /** Só no feed: item foi para a lixeira. */
    val excluidoEm: JsonElement? = null,
    val mime: String? = null,
    val modificadoEm: Long? = null,
) {
    val pasta get() = tipo == "pasta"
    val excluido get() = excluidoEm != null && excluidoEm != JsonNull

    /** Igualdade do estado remoto (ignora sha256, mime e datas, como o desktop). */
    fun mesmo(o: No?) = o != null && id == o.id && paiId == o.paiId && nome == o.nome && tipo == o.tipo &&
        tamanho == o.tamanho && versaoId == o.versaoId
}

@Serializable
data class Bloco(val sha256: String, val tamanho: Int)

@Serializable
data class Conteudo(val blocos: List<Bloco>, val tamanho: Long) {
    fun assinatura() = sha256(blocos.joinToString("") { "${it.sha256}:${it.tamanho};" }.toByteArray())
    /** Mesmo cálculo do servidor: sha256 da concatenação dos hashes dos blocos. */
    fun shaServidor() = sha256(blocos.joinToString("") { it.sha256 }.toByteArray())
}

@Serializable
data class Base(val remoto: No, val assinatura: String)

@Serializable
data class Pendente(val envio: String, val assinatura: String, val concluir: Boolean)

@Serializable
data class Perfil(
    val id: String,
    val login: String,
    val nome: String,
    val raizId: String,
    val avatar: String? = null,
    val administrador: Boolean = false,
)

@Serializable
data class Autorizacao(val id: String, val segredo: String, val codigo: String, val expiraEm: Long, val intervalo: Long)

@Serializable
data class Pagina(val itens: List<No>, val proximo: String? = null)

/** Item da Atividade. tipo: enviado, baixado, excluido, conflito, preservado, falha, ignorado, aviso. */
@Serializable
data class Evento(val tipo: String, val caminho: String, val texto: String, val quando: Long)

/** Estado da sincronização mostrado na tela e na notificação. */
class Painel {
    @Volatile var fase = ""
    @Volatile var item = ""
    @Volatile var bytes = 0L
    @Volatile var total = 0L
    @Volatile var ultima = 0L
    @Volatile var erro: String? = null
    @Volatile var feitos = 0L
    @Volatile var itens = 0L
    private val lista = ArrayList<Evento>()
    var aoMudar: (() -> Unit)? = null

    fun atividade(): List<Evento> = synchronized(lista) { lista.toList() }
    fun evento(tipo: String, caminho: String, texto: String) {
        synchronized(lista) {
            lista.add(0, Evento(tipo, caminho, texto, agora()))
            while (lista.size > 200) lista.removeAt(lista.size - 1)
        }
        aoMudar?.invoke()
    }
    fun progresso(fase: String, item: String, bytes: Long, total: Long) {
        this.fase = fase; this.item = item; this.bytes = bytes; this.total = total
        aoMudar?.invoke()
    }
}

/** Erros que valem para o ciclo todo (não adianta seguir para o próximo arquivo). */
fun erroGeral(e: String) = listOf("pausada", "HTTP 5", "HTTP 401", "HTTP 403", "HTTP 429", "conexão", "timed out", "Pasta local", "disco trocado")
    .any { e.contains(it) }
