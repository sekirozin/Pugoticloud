package com.pugotilab.cloud

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.pugotilab.cloud.motor.ErroPugoti
import com.pugotilab.cloud.motor.JSON
import kotlinx.serialization.Serializable
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit

class App : Application() {
    lateinit var conta: Conta
        private set

    override fun onCreate() {
        super.onCreate()
        conta = Conta(this)
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CANAL, "Sincronização e envios", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Progresso da sincronização da pasta Pugoticloud e dos envios"
        })
        Agenda.periodica(this)
    }

    companion object { const val CANAL = "sincronizacao" }
}

/** Agendamentos: periódico só no Wi‑Fi (rede sem cobrança); "agora" e envios em qualquer rede. */
object Agenda {
    fun periodica(c: Context) {
        val conta = (c.applicationContext as App).conta
        val wm = WorkManager.getInstance(c)
        if (!conta.conectada || conta.config?.modo == Modo.NENHUMA) { wm.cancelUniqueWork("sincronizar"); return }
        val req = PeriodicWorkRequestBuilder<SincronizarWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).setRequiresBatteryNotLow(true).build())
            .build()
        wm.enqueueUniquePeriodicWork("sincronizar", ExistingPeriodicWorkPolicy.UPDATE, req)
    }

    fun agora(c: Context) {
        val req = OneTimeWorkRequestBuilder<SincronizarWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST).build()
        WorkManager.getInstance(c).enqueueUniqueWork("sincronizar-agora", ExistingWorkPolicy.KEEP, req)
    }

    fun envios(c: Context) {
        val req = OneTimeWorkRequestBuilder<EnviarWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST).build()
        WorkManager.getInstance(c).enqueueUniqueWork("enviar", ExistingWorkPolicy.APPEND_OR_REPLACE, req)
    }
}

private fun notificacao(c: Context, titulo: String, texto: String, progresso: Int? = null) =
    NotificationCompat.Builder(c, App.CANAL)
        .setSmallIcon(R.drawable.ic_notificacao).setContentTitle(titulo).setContentText(texto)
        .setStyle(NotificationCompat.BigTextStyle().bigText(texto))
        .setOngoing(true).setOnlyAlertOnce(true).setSilent(true)
        .setContentIntent(PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
        .apply { if (progresso != null) setProgress(100, progresso, progresso < 0) }
        .build()

private fun infoPrimeiroPlano(c: Context, id: Int, titulo: String, texto: String, progresso: Int? = null) =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ForegroundInfo(id, notificacao(c, titulo, texto, progresso), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    else ForegroundInfo(id, notificacao(c, titulo, texto, progresso))

class SincronizarWorker(c: Context, p: WorkerParameters) : CoroutineWorker(c, p) {
    override suspend fun getForegroundInfo() = infoPrimeiroPlano(applicationContext, 1, "Pugoticloud", "Sincronizando…", -1)

    override suspend fun doWork(): Result {
        runCatching { setForeground(getForegroundInfo()) }
        val painel = Sincronizacao.painel
        val antes = painel.aoMudar
        var ultimo = 0L
        painel.aoMudar = {
            antes?.invoke()
            val agora = System.currentTimeMillis()
            if (agora - ultimo > 1000) {
                ultimo = agora
                val (t, d) = Sincronizacao.resumo(applicationContext)
                val pct = if (painel.itens > 0) (painel.feitos * 100 / painel.itens).toInt() else -1
                runCatching { setForegroundAsync(infoPrimeiroPlano(applicationContext, 1, t, d, pct)) }
            }
        }
        val erro = try { Sincronizacao.ciclo(applicationContext) } finally { painel.aoMudar = antes }
        // Sem rede/servidor: tenta de novo mais tarde; outros erros ficam na tela.
        return if (erro != null && (erro.contains("conexão") || erro.contains("timed out") || erro.contains("HTTP 5"))) Result.retry() else Result.success()
    }
}

/** Item da fila de envios (arquivo já copiado para o espaço do app). */
@Serializable
data class ItemFila(val arquivo: String, val nome: String, val paiId: String, val pastaNome: String)

object Fila {
    private fun pasta(c: Context) = File(c.filesDir, "fila").apply { mkdirs() }

    fun itens(c: Context): List<Pair<File, ItemFila>> = pasta(c).listFiles { f -> f.name.endsWith(".json") }.orEmpty().sortedBy { it.name }.mapNotNull { j ->
        runCatching { j to JSON.decodeFromString(ItemFila.serializer(), j.readText()) }.getOrNull()
    }

    fun nomeDe(c: Context, uri: Uri): String =
        c.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
            ?: uri.lastPathSegment?.substringAfterLast('/') ?: "arquivo"

    /** Copia o conteúdo para a fila (o app de origem pode revogar o acesso depois) e agenda o envio. */
    fun adicionar(c: Context, uris: List<Uri>, paiId: String, pastaNome: String): Int {
        var n = 0
        for (u in uris) {
            val id = "${System.currentTimeMillis()}-${UUID.randomUUID()}"
            val destino = File(pasta(c), "$id.dados")
            val ok = runCatching { c.contentResolver.openInputStream(u)!!.use { e -> destino.outputStream().use { e.copyTo(it) } } }.isSuccess
            if (!ok) { destino.delete(); continue }
            val nome = nomeDe(c, u).replace('/', '_').ifBlank { "arquivo" }
            File(pasta(c), "$id.json").writeText(JSON.encodeToString(ItemFila.serializer(), ItemFila(destino.name, nome, paiId, pastaNome)))
            n++
        }
        if (n > 0) Agenda.envios(c)
        return n
    }
}

class EnviarWorker(c: Context, p: WorkerParameters) : CoroutineWorker(c, p) {
    override suspend fun getForegroundInfo() = infoPrimeiroPlano(applicationContext, 2, "Enviando ao Pugoticloud", "Preparando…", -1)

    override suspend fun doWork(): Result {
        val conta = (applicationContext as App).conta
        val token = conta.token ?: return Result.failure()
        if (conta.config == null) return Result.failure()
        runCatching { setForeground(getForegroundInfo()) }
        val servidor = conta.servidor()
        val itens = Fila.itens(applicationContext)
        itens.forEachIndexed { i, (json, item) ->
            val arquivo = File(json.parentFile, item.arquivo)
            if (!arquivo.isFile) { json.delete(); return@forEachIndexed }
            try {
                servidor.enviarAvulso(token, item.paiId, item.nome, { arquivo.inputStream() }) { feito, total ->
                    val pct = if (total > 0) (feito * 100 / total).toInt() else -1
                    runCatching { setForegroundAsync(infoPrimeiroPlano(applicationContext, 2, "Enviando ${i + 1} de ${itens.size}", "${item.nome} → ${item.pastaNome}", pct)) }
                }
                Sincronizacao.painel.evento("enviado", "${item.pastaNome}/${item.nome}", "Enviado")
                arquivo.delete(); json.delete()
            } catch (e: ErroPugoti) {
                val m = e.message ?: ""
                if (m.contains("conexão") || m.contains("timed out") || m.contains("HTTP 5")) return Result.retry()
                // Erro definitivo (pasta apagada, nome inválido…): registra e tira da fila.
                Sincronizacao.painel.evento("falha", "${item.pastaNome}/${item.nome}", m)
                arquivo.delete(); json.delete()
            }
        }
        return Result.success()
    }
}
