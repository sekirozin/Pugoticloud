package com.pugotilab.cloud

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.pugotilab.cloud.motor.Banco
import com.pugotilab.cloud.motor.Base
import com.pugotilab.cloud.motor.JSON
import com.pugotilab.cloud.motor.No
import com.pugotilab.cloud.motor.Pendente
import com.pugotilab.cloud.motor.agora

/** Estado do motor em SQLite (mesmas tabelas do desktop). Um arquivo por conta e pasta local. */
class BancoSqlite(contexto: Context, nome: String) : SQLiteOpenHelper(contexto, nome, null, 1), Banco {
    override fun onCreate(db: SQLiteDatabase) {
        listOf(
            "CREATE TABLE cache_local(path TEXT PRIMARY KEY, marca TEXT NOT NULL, conteudo TEXT NOT NULL)",
            "CREATE TABLE remoto(id TEXT PRIMARY KEY, dados TEXT NOT NULL)",
            "CREATE TABLE base(path TEXT PRIMARY KEY, dados TEXT NOT NULL)",
            "CREATE TABLE pendente(path TEXT PRIMARY KEY, dados TEXT NOT NULL)",
            "CREATE TABLE downloads(path TEXT PRIMARY KEY)",
            "CREATE TABLE meta(chave TEXT PRIMARY KEY, valor TEXT NOT NULL)",
        ).forEach(db::execSQL)
    }
    override fun onUpgrade(db: SQLiteDatabase, antes: Int, depois: Int) {}
    override fun onConfigure(db: SQLiteDatabase) { db.enableWriteAheadLogging() }

    private val db get() = writableDatabase
    private fun mapa(sql: String, args: Array<String>? = null): Map<String, String> {
        val out = HashMap<String, String>()
        db.rawQuery(sql, args).use { c -> while (c.moveToNext()) out[c.getString(0)] = c.getString(1) }
        return out
    }
    private fun um(sql: String, args: Array<String>): String? = db.rawQuery(sql, args).use { if (it.moveToFirst()) it.getString(0) else null }
    private fun por(tabela: String, chave: String, valor: String) = ContentValues().apply { put(chave, valor) }.let { v ->
        { col: String, dado: String -> v.put(col, dado); db.insertWithOnConflict(tabela, null, v, SQLiteDatabase.CONFLICT_REPLACE) }
    }
    private inline fun transacao(f: () -> Unit) { db.beginTransaction(); try { f(); db.setTransactionSuccessful() } finally { db.endTransaction() } }

    override fun bases(): Map<String, Base> = mapa("SELECT path, dados FROM base").mapValues { JSON.decodeFromString(Base.serializer(), it.value) }
    override fun gravarBase(caminho: String, base: Base) = transacao {
        por("base", "path", caminho)("dados", JSON.encodeToString(Base.serializer(), base))
        db.delete("pendente", "path=?", arrayOf(caminho))
    }
    override fun esquecerBase(caminho: String) { db.delete("base", "path=?", arrayOf(caminho)) }

    override fun pendente(caminho: String) = um("SELECT dados FROM pendente WHERE path=?", arrayOf(caminho))?.let { JSON.decodeFromString(Pendente.serializer(), it) }
    override fun gravarPendente(caminho: String, p: Pendente) { por("pendente", "path", caminho)("dados", JSON.encodeToString(Pendente.serializer(), p)) }
    override fun apagarPendente(caminho: String) { db.delete("pendente", "path=?", arrayOf(caminho)) }

    override fun baixando(caminho: String) = um("SELECT path FROM downloads WHERE path=?", arrayOf(caminho)) != null
    override fun marcarBaixando(caminho: String) { db.insertWithOnConflict("downloads", null, ContentValues().apply { put("path", caminho) }, SQLiteDatabase.CONFLICT_IGNORE) }
    override fun desmarcarBaixando(caminho: String) { db.delete("downloads", "path=?", arrayOf(caminho)) }

    override fun meta(chave: String) = um("SELECT valor FROM meta WHERE chave=?", arrayOf(chave))
    override fun gravarMeta(chave: String, valor: String) { por("meta", "chave", chave)("valor", valor) }

    override fun remotos(): Map<String, No> = mapa("SELECT id, dados FROM remoto").mapValues { JSON.decodeFromString(No.serializer(), it.value) }
    override fun aplicarRemotos(mudancas: Map<String, No?>, seq: Long) = transacao {
        for ((id, n) in mudancas) {
            if (n == null) db.delete("remoto", "id=?", arrayOf(id)) else por("remoto", "id", id)("dados", JSON.encodeToString(No.serializer(), n))
        }
        gravarMeta("seq", seq.toString())
    }
    override fun trocarRemotos(todos: Collection<No>, seq: Long) = transacao {
        db.delete("remoto", null, null)
        todos.forEach { por("remoto", "id", it.id)("dados", JSON.encodeToString(No.serializer(), it)) }
        gravarMeta("seq", seq.toString()); gravarMeta("inventario_em", agora().toString())
    }

    override fun cacheLocal(): Map<String, Pair<String, String>> {
        val out = HashMap<String, Pair<String, String>>()
        db.rawQuery("SELECT path, marca, conteudo FROM cache_local", null).use { c -> while (c.moveToNext()) out[c.getString(0)] = c.getString(1) to c.getString(2) }
        return out
    }
    override fun atualizarCache(novos: List<Triple<String, String, String>>, removidos: Collection<String>) = transacao {
        novos.forEach { (p, m, c) -> db.insertWithOnConflict("cache_local", null, ContentValues().apply { put("path", p); put("marca", m); put("conteudo", c) }, SQLiteDatabase.CONFLICT_REPLACE) }
        removidos.forEach { db.delete("cache_local", "path=?", arrayOf(it)) }
    }
}
