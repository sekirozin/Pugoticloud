package com.pugotilab.cloud.motor

/**
 * Estado persistente do motor (o mesmo esquema do desktop): base (último estado sincronizado por caminho),
 * remoto (cópia do servidor por id, atualizada pelo feed), pendente (envios a retomar), downloads (em
 * andamento), cache_local (hash por marca de arquivo) e meta. No Android é SQLite; nos testes, memória.
 */
interface Banco {
    fun bases(): Map<String, Base>
    fun gravarBase(caminho: String, base: Base)
    fun esquecerBase(caminho: String)

    fun pendente(caminho: String): Pendente?
    fun gravarPendente(caminho: String, p: Pendente)
    fun apagarPendente(caminho: String)

    fun baixando(caminho: String): Boolean
    fun marcarBaixando(caminho: String)
    fun desmarcarBaixando(caminho: String)

    fun meta(chave: String): String?
    fun gravarMeta(chave: String, valor: String)

    fun remotos(): Map<String, No>
    /** Aplica mudanças do feed (null = removido) e o novo cursor, numa transação. */
    fun aplicarRemotos(mudancas: Map<String, No?>, seq: Long)
    /** Substitui tudo pelo inventário completo, numa transação. */
    fun trocarRemotos(todos: Collection<No>, seq: Long)

    /** caminho → (marca, conteúdo JSON). */
    fun cacheLocal(): Map<String, Pair<String, String>>
    fun atualizarCache(novos: List<Triple<String, String, String>>, removidos: Collection<String>)
}

/** Banco em memória (testes e modo sem disco). */
class BancoMemoria : Banco {
    private val base = HashMap<String, Base>()
    private val pend = HashMap<String, Pendente>()
    private val down = HashSet<String>()
    private val meta = HashMap<String, String>()
    private val rem = HashMap<String, No>()
    private val cache = HashMap<String, Pair<String, String>>()

    @Synchronized override fun bases() = HashMap(base)
    @Synchronized override fun gravarBase(caminho: String, base: Base) { this.base[caminho] = base; pend.remove(caminho) }
    @Synchronized override fun esquecerBase(caminho: String) { base.remove(caminho) }
    @Synchronized override fun pendente(caminho: String) = pend[caminho]
    @Synchronized override fun gravarPendente(caminho: String, p: Pendente) { pend[caminho] = p }
    @Synchronized override fun apagarPendente(caminho: String) { pend.remove(caminho) }
    @Synchronized override fun baixando(caminho: String) = caminho in down
    @Synchronized override fun marcarBaixando(caminho: String) { down.add(caminho) }
    @Synchronized override fun desmarcarBaixando(caminho: String) { down.remove(caminho) }
    @Synchronized override fun meta(chave: String) = meta[chave]
    @Synchronized override fun gravarMeta(chave: String, valor: String) { meta[chave] = valor }
    @Synchronized override fun remotos() = HashMap(rem)
    @Synchronized override fun aplicarRemotos(mudancas: Map<String, No?>, seq: Long) {
        for ((id, n) in mudancas) if (n == null) rem.remove(id) else rem[id] = n
        meta["seq"] = seq.toString()
    }
    @Synchronized override fun trocarRemotos(todos: Collection<No>, seq: Long) {
        rem.clear(); todos.forEach { rem[it.id] = it }
        meta["seq"] = seq.toString(); meta["inventario_em"] = agora().toString()
    }
    @Synchronized override fun cacheLocal() = HashMap(cache)
    @Synchronized override fun atualizarCache(novos: List<Triple<String, String, String>>, removidos: Collection<String>) {
        novos.forEach { cache[it.first] = it.second to it.third }; removidos.forEach { cache.remove(it) }
    }
}
