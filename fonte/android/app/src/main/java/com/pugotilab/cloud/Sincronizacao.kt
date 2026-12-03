package com.pugotilab.cloud

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import com.pugotilab.cloud.motor.ErroPugoti
import com.pugotilab.cloud.motor.Motor
import com.pugotilab.cloud.motor.Painel
import com.pugotilab.cloud.motor.sha256
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/** Um único ciclo de cada vez (WorkManager, botão "Sincronizar agora" e abertura do app usam o mesmo). */
object Sincronizacao {
    val painel = Painel()
    val pausa = AtomicBoolean(false)
    private val trava = Mutex()

    /** Incrementado a cada mudança do painel: a tela observa para redesenhar. */
    private val _versao = MutableStateFlow(0L)
    val versao: StateFlow<Long> = _versao
    @Volatile var rodando = false
        private set

    init { painel.aoMudar = { _versao.value++ } }

    /** Pasta visível no armazenamento interno, como a do computador. */
    fun pastaLocal(): File = File(Environment.getExternalStorageDirectory(), "Pugoticloud")

    /** Android 11+: "acesso a todos os arquivos"; antes disso, permissão de armazenamento comum. */
    fun temPermissao(contexto: Context): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Environment.isExternalStorageManager()
        else contexto.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED

    /** Roda um ciclo se houver o que sincronizar. Retorna a mensagem de erro (ou null). */
    suspend fun ciclo(contexto: Context): String? {
        val conta = (contexto.applicationContext as App).conta
        val c = conta.config ?: return null
        val token = conta.token ?: return null
        if (c.modo == Modo.NENHUMA) return null
        if (!temPermissao(contexto)) return "Permita o acesso aos arquivos para sincronizar a pasta Pugoticloud".also { painel.erro = it; _versao.value++ }
        return trava.withLock {
            rodando = true; _versao.value++
            try {
                val raiz = pastaLocal().apply { mkdirs() }
                val selecionadas = if (c.modo == Modo.TUDO) listOf(c.perfil.raizId) else c.pastas.map { it.id }
                val nomeBanco = "sync-" + sha256("${c.servidor}|${c.perfil.id}|${raiz.path}".toByteArray()).take(24) + ".db"
                val motor = Motor(BancoSqlite(contexto, nomeBanco), raiz, conta.servidor(), token, c.perfil.raizId, selecionadas, painel, pausa)
                motor.ciclo(); null
            } catch (e: ErroPugoti) {
                painel.fase = "erro"; painel.erro = e.message; e.message
            } catch (e: Exception) {
                painel.fase = "erro"; painel.erro = "Erro inesperado: ${e.message}"; painel.erro
            } finally {
                rodando = false; _versao.value++
            }
        }
    }

    /** Texto curto do estado, para a tela e a notificação. */
    fun resumo(contexto: Context): Pair<String, String> {
        val conta = (contexto.applicationContext as App).conta
        val p = painel
        return when {
            conta.config?.modo == Modo.NENHUMA -> "Sincronização desligada" to "Navegue e envie arquivos pela aba Arquivos"
            pausa.get() -> "Sincronização pausada" to ""
            rodando && p.itens > 0 -> "Sincronizando — ${p.feitos * 100 / p.itens}%" to "${p.feitos} de ${p.itens} itens conferidos" + if (p.item.isNotEmpty() && p.fase != "verificando") "\n${if (p.fase == "baixando") "Baixando" else "Enviando"}: ${p.item.substringAfterLast('/')}" else ""
            rodando -> "Verificando arquivos…" to "Lendo a pasta e as mudanças da nuvem"
            p.fase == "erro" -> (if (p.erro?.contains("conexão") == true || p.erro?.contains("timed out") == true) "Sem conexão com o servidor" else "Erro na sincronização") to (p.erro ?: "")
            p.ultima > 0 -> "Arquivos em dia" to ("Última sincronização: " + relativo(p.ultima) + (p.erro?.let { "\n$it" } ?: ""))
            else -> "Aguardando a primeira sincronização" to "Roda sozinha no Wi‑Fi; ou toque em Sincronizar agora"
        }
    }
}

fun relativo(seg: Long): String {
    val d = System.currentTimeMillis() / 1000 - seg
    return when {
        d < 60 -> "agora"
        d < 3600 -> "há ${d / 60} min"
        d < 86400 -> "há ${d / 3600} h"
        else -> "há ${d / 86400} dia(s)"
    }
}
