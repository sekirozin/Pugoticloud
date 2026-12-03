package com.pugotilab.cloud.motor

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.text.Normalizer
import java.util.TreeMap
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

/** Arquivos reconciliados ao mesmo tempo (a latência do servidor domina). */
private const val PARALELO = 4

private val RESERVADOS = setOf("CON", "PRN", "AUX", "NUL") + (1..9).flatMap { listOf("COM$it", "LPT$it") }

/** Nome aceito nos dois lados (mesmas regras do desktop, que também valem no Windows). */
fun nomeValido(nome: String): Boolean {
    val stem = nome.substringBefore('.').uppercase()
    return nome.isNotEmpty() && nome != "." && nome != ".." && !nome.endsWith(' ') && !nome.endsWith('.') &&
        nome.trim() == nome && nome.toByteArray().size <= 240 &&
        nome.none { it < ' ' || it in "<>:\"/\\|?*" } && stem !in RESERVADOS &&
        Normalizer.isNormalized(nome, Normalizer.Form.NFC)
}

fun interno(n: String) = n.startsWith(".pugoticloud-")

private val GERADAS = setOf("node_modules", ".gradle", "__pycache__", ".pytest_cache", ".mypy_cache", ".venv", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache")
private val GERADAS_EM_PROJETO = mapOf(
    "build" to listOf("build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"),
    "target" to listOf("Cargo.toml", "pom.xml"),
)

/** Se [rel] está dentro de (ou é) uma pasta gerada por ferramentas de programação. */
fun gerada(rel: String, existe: (String) -> Boolean): Boolean {
    val partes = rel.split('/')
    partes.forEachIndexed { i, n ->
        if (n in GERADAS) return true
        GERADAS_EM_PROJETO[n]?.let { marcas ->
            val pai = partes.subList(0, i).joinToString("/")
            if (marcas.any { existe(if (pai.isEmpty()) it else "$pai/$it") }) return true
        }
    }
    return false
}

private fun ehLink(f: File) = Files.isSymbolicLink(f.toPath())

fun caminhoSeguro(raiz: File, rel: String): File {
    var p = raiz
    for (n in rel.split('/').filter { it.isNotEmpty() }) {
        if (!nomeValido(n) || interno(n)) throw ErroPugoti("Nome incompatível: $n")
        p = File(p, n)
        if (ehLink(p)) throw ErroPugoti("Link simbólico ignorado: $rel")
    }
    return p
}

private fun continuar(pausa: AtomicBoolean) { if (pausa.get()) throw ErroPugoti("Sincronização pausada") }

fun lerConteudo(f: File, pausa: AtomicBoolean): Conteudo {
    if (!f.isFile) throw ErroPugoti("O item não é arquivo regular")
    val (tam, mod) = f.length() to f.lastModified()
    val c = FileInputStream(f).use { lerBlocos(it) { continuar(pausa) } }
    if (f.length() != tam || f.lastModified() != mod || c.tamanho != tam) {
        throw ErroPugoti("Arquivo mudou durante a leitura; nova tentativa no próximo ciclo")
    }
    return c
}

private fun confereManifesto(f: File, c: Conteudo): Boolean {
    if (!f.isFile || f.length() != c.tamanho) return false
    FileInputStream(f).use { e ->
        val buf = ByteArray(8 * 1024 * 1024)
        for (b in c.blocos) {
            if (b.tamanho > buf.size) throw ErroPugoti("Bloco remoto inválido")
            val n = lerTudo(e, buf, b.tamanho)
            if (n != b.tamanho || sha256(buf, n) != b.sha256) return false
        }
    }
    return true
}

/** Marca barata de "não mudou": tamanho, mtime e chave do arquivo. Null se mexido há menos de 2 s. */
private fun marca(f: File): String? {
    val a = try { Files.readAttributes(f.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS) } catch (_: Exception) { return null }
    val mtime = a.lastModifiedTime().toMillis()
    if (System.currentTimeMillis() - mtime < 2000) return null
    return "${a.size()}:${a.lastModifiedTime().to(java.util.concurrent.TimeUnit.NANOSECONDS)}:${a.fileKey()}"
}

private class Local(val pasta: Boolean, val conteudo: Conteudo?)

/**
 * Motor de sincronização (porta do motor do desktop). [selecionadas] são ids de pastas da nuvem; a raiz
 * significa tudo. Ciclo seguro para repetir: o estado fica no [banco] e nenhuma exclusão é propagada se a
 * pasta local sumir ou for trocada.
 */
class Motor(
    private val banco: Banco,
    private val raiz: File,
    val servidor: Servidor,
    val token: String,
    val raizId: String,
    val selecionadas: List<String>,
    val painel: Painel,
    val pausa: AtomicBoolean = AtomicBoolean(false),
    private val aparelho: String = "Android",
) {
    private val avisados = HashSet<String>()
    private val criandoPastas = Mutex()

    init {
        if (!raiz.isDirectory || ehLink(raiz)) throw ErroPugoti("Pasta local ausente ou inválida; sincronização suspensa")
        val marcador = File(raiz, ".pugoticloud-raiz")
        val id = banco.meta("raiz")
        if (id != null) {
            if (runCatching { marcador.readText() }.getOrNull() != id) throw ErroPugoti("Pasta local trocada ou disco desconectado. Nenhuma exclusão foi propagada")
        } else {
            val novo = if (marcador.isFile) marcador.readText() else UUID.randomUUID().toString().also { marcador.writeText(it) }
            banco.gravarMeta("raiz", novo)
        }
    }

    private fun evento(tipo: String, caminho: String, texto: String) = painel.evento(tipo, caminho, texto)
    private fun avisar(tipo: String, caminho: String, texto: String) {
        val novo = synchronized(avisados) { avisados.add("$texto\u0000$caminho") }
        if (novo) evento(tipo, caminho, texto)
    }
    private fun gravar(caminho: String, n: No, assinatura: String) = banco.gravarBase(caminho, Base(n, assinatura))

    // ---------- estado remoto ----------

    private fun inventarioCompleto(): Pair<Map<String, No>, Long> {
        val nos = HashMap<String, No>(); var apos = ""; var seq: Long? = null; val paginas = HashSet<String>()
        while (true) {
            continuar(pausa)
            val r = servidor.api("GET", "/api/desktop/inventario?apos=$apos${seq?.let { "&seq=$it" } ?: ""}", token).jsonObject
            seq = r["seq"]?.jsonPrimitive?.longOrNull ?: throw ErroPugoti("Inventário inválido")
            JSON.decodeFromJsonElement<List<No>>(r["itens"] ?: throw ErroPugoti("Inventário inválido")).forEach {
                Servidor.uuid(it.id); nos[it.id] = it
            }
            painel.progresso("verificando", "Lista da nuvem", nos.size.toLong(), 0)
            val prox = r["proximo"]?.jsonPrimitive?.contentOrNull ?: break
            Servidor.uuid(prox); if (!paginas.add(prox)) throw ErroPugoti("Paginação repetida"); apos = prox
        }
        return nos to (seq ?: 0)
    }

    /** Estado remoto por id: feed /api/mudancas, com inventário completo na 1ª vez, a cada 24 h ou se preciso. */
    private fun remotos(): Pair<Map<String, No>, Set<String>> {
        val seq = banco.meta("seq")?.toLongOrNull()
        val quando = banco.meta("inventario_em")?.toLongOrNull() ?: 0
        var completo = seq == null || agora() - quando > 24 * 3600
        var nos: MutableMap<String, No> = HashMap()
        if (!completo && seq != null) {
            nos = HashMap(banco.remotos()); var desde: Long = seq
            while (true) {
                continuar(pausa)
                val r = servidor.api("GET", "/api/mudancas?desde=$desde", token).jsonObject
                val novo = r["seq"]?.jsonPrimitive?.longOrNull ?: throw ErroPugoti("Feed de mudanças inválido")
                if (novo < desde) { completo = true; break }
                val lista = r["mudancas"]?.jsonArray ?: break
                if (lista.isEmpty()) break
                val aplicar = LinkedHashMap<String, No?>()
                for (m in lista) {
                    val o = m.jsonObject
                    val id = o["id"]?.jsonPrimitive?.contentOrNull ?: throw ErroPugoti("Mudança sem id")
                    val n = o["no"]?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.let { JSON.decodeFromJsonElement<No>(it) }
                    if (n != null && !n.excluido) {
                        if (o["op"]?.jsonPrimitive?.contentOrNull == "restaurado" && n.pasta) completo = true
                        aplicar[id] = n; nos[id] = n
                    } else { aplicar[id] = null; nos.remove(id) }
                }
                banco.aplicarRemotos(aplicar, novo)
                if (completo || novo == desde) break
                desde = novo
            }
        }
        if (completo) {
            val (todos, s) = inventarioCompleto()
            banco.trocarRemotos(todos.values, s)
            nos = HashMap(todos)
        }
        return caminhos(nos)
    }

    /** Caminho de cada nó; nomes incompatíveis, órfãos e colisões de maiúsculas ficam de fora (com aviso). */
    private fun caminhos(nos: Map<String, No>): Pair<Map<String, No>, Set<String>> {
        val out = TreeMap<String, No>(); val ignorados = HashSet<String>(); val chaves = HashMap<String, String>()
        nos@ for (n in nos.values) {
            if (n.id == raizId) continue
            val partes = ArrayList<String>(); var atual = n; val vistos = HashSet<String>()
            while (atual.id != raizId) {
                if (!vistos.add(atual.id)) { avisar("ignorado", n.nome, "Ciclo de pastas na nuvem ignorado"); continue@nos }
                partes.add(atual.nome)
                atual = atual.paiId?.let { nos[it] } ?: continue@nos
            }
            partes.reverse()
            val i = partes.indexOfFirst { !nomeValido(it) || interno(it) }
            if (i >= 0) {
                val p = partes.subList(0, i + 1).joinToString("/")
                if (i + 1 == partes.size) avisar("ignorado", p, "Nome não permitido no celular; fica só na nuvem")
                ignorados.add(p); continue
            }
            val caminho = partes.joinToString("/")
            val outro = chaves.put(caminho.lowercase(), caminho)
            if (outro != null) {
                avisar("ignorado", caminho, "Nome igual a $outro exceto por maiúsculas; os dois ficam só na nuvem")
                ignorados.add(outro); ignorados.add(caminho); out.remove(outro); continue
            }
            if (caminho !in ignorados) out[caminho] = n
        }
        return out to ignorados
    }

    // ---------- varredura local ----------

    private fun varrer(): Pair<Map<String, Local>, Set<String>> {
        val cache = banco.cacheLocal()
        val itens = TreeMap<String, Local>(); val ignorados = HashSet<String>(); val fila = ArrayDeque(listOf(""))
        val novos = ArrayList<Triple<String, String, String>>(); val vistos = HashSet<String>(); var lidos = 0L; var geradas = 0
        while (fila.isNotEmpty()) {
            val rel = fila.removeLast()
            continuar(pausa)
            val p = caminhoSeguro(raiz, rel)
            val nomes = HashSet<String>()
            val filhos = p.listFiles() ?: throw ErroPugoti("Pasta local indisponível: não foi possível ler ${p.path}")
            for (e in filhos.sortedBy { it.name }) {
                val nome = e.name
                if (interno(nome)) continue
                val r = if (rel.isEmpty()) nome else "$rel/$nome"
                if (!nomeValido(nome) || runCatching { caminhoSeguro(raiz, r) }.isFailure) {
                    ignorados.add(r); avisar("ignorado", r, "Nome ou link não suportado; não sincronizado"); continue
                }
                if (!nomes.add(nome.lowercase())) {
                    ignorados.add(r); avisar("ignorado", r, "Outro item tem o mesmo nome com maiúsculas diferentes; não sincronizado"); continue
                }
                if (e.isDirectory && gerada(r) { File(raiz, it).exists() }) { geradas++; continue }
                if (e.isDirectory) { itens[r] = Local(true, null); fila.addLast(r) }
                else if (e.isFile) {
                    val m = marca(e)
                    val guardado = cache[r]?.takeIf { m != null && it.first == m }?.let { runCatching { JSON.decodeFromString(Conteudo.serializer(), it.second) }.getOrNull() }
                    val c = guardado ?: try {
                        painel.progresso("verificando", r, lidos, 0)
                        lerConteudo(e, pausa).also { lidos++; if (m != null) novos.add(Triple(r, m, JSON.encodeToString(Conteudo.serializer(), it))) }
                    } catch (x: ErroPugoti) {
                        if (erroGeral(x.message ?: "")) throw x
                        ignorados.add(r); evento("falha", r, "Não foi possível ler; tenta de novo no próximo ciclo (${x.message})"); continue
                    }
                    vistos.add(r); itens[r] = Local(false, c)
                } else { ignorados.add(r); avisar("ignorado", r, "Item especial do sistema; não sincronizado") }
            }
        }
        banco.atualizarCache(novos, cache.keys.filter { it !in vistos })
        if (geradas > 0) avisar("aviso", "", "$geradas pasta(s) geradas por ferramentas de programação não são sincronizadas (node_modules, build do Gradle, target…)")
        return itens to ignorados
    }

    // ---------- transferências ----------

    private fun manifesto(n: No): Conteudo {
        val v = Servidor.uuid(n.versaoId, "Versão")
        return servidor.obter("GET", "/api/desktop/nos/${n.id}/manifesto/$v", token)
    }

    /** Garante as pastas do caminho na nuvem (envios paralelos para a mesma pasta nova criam uma só). */
    private suspend fun pais(caminho: String, remotos: MutableMap<String, No>): String {
        var pai = raizId; var prefixo = ""
        val partes = caminho.split('/')
        for (nome in partes.dropLast(1)) {
            prefixo = if (prefixo.isEmpty()) nome else "$prefixo/$nome"
            fun existente(): String? = synchronized(remotos) { remotos[prefixo] }?.let {
                if (!it.pasta) throw ErroPugoti("Arquivo ocupa o caminho de uma pasta") else it.id
            }
            val achado = existente()
            if (achado != null) { pai = achado; continue }
            criandoPastas.withLock {
                val ja = existente()
                if (ja != null) pai = ja
                else {
                    val n = servidor.criarPasta(token, pai, nome)
                    pai = n.id; gravar(prefixo, n, ""); synchronized(remotos) { remotos[prefixo] = n }
                }
            }
        }
        return pai
    }

    private suspend fun enviar(caminho: String, c: Conteudo, base: Base?, remotos: MutableMap<String, No>): Pair<No, Boolean> {
        val pai = pais(caminho, remotos); val nome = caminho.substringAfterLast('/'); val assinatura = c.assinatura()
        var p = banco.pendente(caminho)?.takeIf { it.assinatura == assinatura }
        if (p == null) {
            val corpo = JSON.encodeToJsonElement(EnvioNovo.serializer(), EnvioNovo(pai, nome, c.tamanho, c.blocos, base?.remoto?.versaoId, base == null))
            val r = servidor.api("POST", "/api/envios", token, corpo)
            p = Pendente(r.texto("envioId") ?: throw ErroPugoti("Envio sem ID"), assinatura, false)
        }
        Servidor.uuid(p.envio, "Envio")
        banco.gravarPendente(caminho, p)
        val local = caminhoSeguro(raiz, caminho)
        if (!p.concluir) {
            var bytes = 0L
            FileInputStream(local).use { e ->
                val buf = ByteArray(BLOCO)
                c.blocos.forEachIndexed { i, b ->
                    continuar(pausa)
                    val n = lerTudo(e, buf, b.tamanho)
                    if (n != b.tamanho || sha256(buf, n) != b.sha256) throw ErroPugoti("Arquivo mudou durante o envio: $caminho")
                    val code = servidor.enviarBloco(token, p.envio, i, buf, n)
                    if (code !in 200..299) {
                        if (code == 404) banco.apagarPendente(caminho)
                        throw ErroPugoti("HTTP $code ao enviar $caminho")
                    }
                    bytes += n; painel.progresso("enviando", caminho, bytes, c.tamanho)
                }
            }
            if (lerConteudo(local, pausa) != c) throw ErroPugoti("Arquivo alterado antes de concluir")
            p = p.copy(concluir = true); banco.gravarPendente(caminho, p)
        }
        continuar(pausa)
        val r = try {
            servidor.api("POST", "/api/envios/${p.envio}/concluir", token, buildJsonObject { put("aparelho", aparelho) }).jsonObject
        } catch (e: ErroPugoti) {
            if (e.message?.contains("HTTP 404") == true) banco.apagarPendente(caminho)
            throw e
        }
        val n: No = JSON.decodeFromJsonElement(r["no"] ?: throw ErroPugoti("Resposta de envio incompleta"))
        evento("enviado", caminho, "Enviado")
        return n to (r["conflito"]?.jsonPrimitive?.contentOrNull == "true")
    }

    private fun guardarLocal(caminho: String) {
        val src = caminhoSeguro(raiz, caminho)
        val lixo = File(raiz, ".pugoticloud-lixeira")
        if (ehLink(lixo)) throw ErroPugoti("Lixeira local inválida")
        lixo.mkdirs()
        val dest = File(lixo, "${agora()}-${UUID.randomUUID()}-${src.name}")
        if (!src.renameTo(dest)) throw ErroPugoti("Não foi possível mover para a lixeira local: $caminho")
        evento("preservado", caminho, "Apagado na nuvem; a cópia deste celular foi guardada em .pugoticloud-lixeira")
    }

    private fun baixar(caminho: String, n: No, antes: Conteudo?) {
        banco.marcarBaixando(caminho)
        val c = manifesto(n)
        if (c.tamanho != n.tamanho || c.blocos.sumOf { it.tamanho.toLong() } != c.tamanho || c.blocos.any { it.tamanho <= 0 || it.tamanho > 8 * 1024 * 1024 }) {
            throw ErroPugoti("Manifesto inválido")
        }
        val dst = caminhoSeguro(raiz, caminho)
        val pasta = dst.parentFile ?: throw ErroPugoti("Caminho inválido"); pasta.mkdirs()
        val versao = Servidor.uuid(n.versaoId, "Versão")
        val temp = File(pasta, ".pugoticloud-download-${n.id}-$versao")
        if (ehLink(temp)) throw ErroPugoti("Arquivo temporário inválido")
        RandomAccessFile(temp, "rw").use { f ->
            var offset = 0L; val buf = ByteArray(8 * 1024 * 1024)
            for (b in c.blocos) {
                continuar(pausa)
                // Retomada: bloco já baixado e íntegro é mantido.
                if (f.length() >= offset + b.tamanho) {
                    f.seek(offset); f.readFully(buf, 0, b.tamanho)
                    if (sha256(buf, b.tamanho) == b.sha256) { offset += b.tamanho; continue }
                }
                servidor.abrirConteudo(token, n.id, versao, offset until offset + b.tamanho).use { r ->
                    if (r.code != 206) throw ErroPugoti("HTTP ${r.code} ao baixar $caminho")
                    val lidos = r.body!!.byteStream().use { lerTudo(it, buf, b.tamanho) }
                    if (lidos != b.tamanho || sha256(buf, lidos) != b.sha256) throw ErroPugoti("Download não passou na verificação de integridade")
                }
                f.seek(offset); f.write(buf, 0, b.tamanho); f.fd.sync()
                offset += b.tamanho; painel.progresso("baixando", caminho, offset, c.tamanho)
            }
            f.setLength(c.tamanho); f.fd.sync()
        }
        continuar(pausa)
        if (antes != null) {
            if (!dst.isFile || lerConteudo(dst, pausa) != antes) throw ErroPugoti("Arquivo local editado durante o download; preservado para o próximo ciclo")
            guardarLocal(caminho)
        }
        // Não sobrescreve um arquivo criado durante a transferência.
        if (dst.exists()) throw ErroPugoti("O destino mudou durante o download; conteúdo preservado")
        Files.move(temp.toPath(), dst.toPath(), StandardCopyOption.ATOMIC_MOVE)
        gravar(caminho, n, lerConteudo(dst, pausa).assinatura())
        banco.desmarcarBaixando(caminho)
        evento("baixado", caminho, "Baixado")
    }

    private fun excluirRemoto(n: No) {
        val corpo = buildJsonObject { put("paiId", n.paiId); put("nome", n.nome); put("versaoId", n.versaoId) }
        servidor.api("POST", "/api/desktop/nos/${n.id}/excluir", token, corpo)
    }

    private suspend fun reconciliarArquivo(p: String, locais: Map<String, Local>, remotos: MutableMap<String, No>, base: Map<String, Base>) {
        val local = locais[p]; val remoto = synchronized(remotos) { remotos[p] }; val b = base[p]
        if (local?.pasta == true || remoto?.pasta == true) {
            if ((local != null && !local.pasta) || (remoto != null && !remoto.pasta)) throw ErroPugoti("Conflito entre arquivo e pasta: $p")
            return
        }
        when {
            local != null && remoto != null -> {
                val c = local.conteudo!!
                if (b != null && b.remoto.mesmo(remoto) && b.assinatura == c.assinatura()) return
                if (remoto.sha256 == c.shaServidor()) { gravar(p, remoto, c.assinatura()); return }
                val rc = manifesto(remoto)
                if (confereManifesto(caminhoSeguro(raiz, p), rc)) gravar(p, remoto, c.assinatura())
                else if (b != null && b.assinatura == c.assinatura()) baixar(p, remoto, c)
                else {
                    val (novo, conflito) = enviar(p, c, b, remotos)
                    if (conflito) {
                        evento("conflito", p, "Editado nos dois lados; a outra versão foi guardada como ${novo.nome}")
                        gravar(p, remoto, c.assinatura()); baixar(p, remoto, c)
                    } else gravar(p, novo, c.assinatura())
                }
            }
            local != null -> {
                val c = local.conteudo!!
                if (b != null && b.assinatura == c.assinatura()) { guardarLocal(p); banco.esquecerBase(p) }
                else {
                    val (n, conflito) = enviar(p, c, null, remotos)
                    if (conflito) throw ErroPugoti("Outro aparelho criou $p; a cópia foi preservada na nuvem")
                    gravar(p, n, c.assinatura()); synchronized(remotos) { remotos[p] = n }
                }
            }
            remoto != null -> {
                if (!banco.baixando(p) && b != null && b.remoto.mesmo(remoto)) {
                    excluirRemoto(remoto); banco.esquecerBase(p); synchronized(remotos) { remotos.remove(p) }
                    evento("excluido", p, "Apagado aqui; movido para a lixeira da nuvem")
                } else baixar(p, remoto, null)
            }
            else -> banco.esquecerBase(p)
        }
    }

    /** Um ciclo completo. Falha num arquivo vai para a Atividade; só erros gerais interrompem. */
    suspend fun ciclo() = withContext(Dispatchers.IO) {
        continuar(pausa)
        val marcador = banco.meta("raiz")
        if (runCatching { File(raiz, ".pugoticloud-raiz").readText() }.getOrNull() != marcador) {
            throw ErroPugoti("Pasta local indisponível ou trocada; nenhuma exclusão propagada")
        }
        val d = servidor.api("GET", "/api/desktop/config")
        if (d.texto("sincronizacao") != "1") throw ErroPugoti("Este servidor ainda não tem sincronização de aparelhos")
        painel.progresso("verificando", "Inventário", 0, 0)
        val (remotosMapa, ignoradosRemotos) = remotos()
        val prefixos = if (raizId in selecionadas) listOf("") else selecionadas.map { id ->
            remotosMapa.entries.firstOrNull { it.value.id == id }?.key ?: throw ErroPugoti("Pasta escolhida não existe mais na nuvem; confira a seleção")
        }
        fun escolhido(p: String) = prefixos.any { it.isEmpty() || p == it || p.startsWith("$it/") }
        val (locais, ignoradosLocais) = varrer()
        val ignorados = ignoradosLocais + ignoradosRemotos
        val base = banco.bases()
        fun existe(x: String) = x in locais || x in remotosMapa || x in base
        fun seguro(p: String) = escolhido(p) && ignorados.none { p == it || p.startsWith("$it/") } && !gerada(p, ::existe)
        val caminhos = (remotosMapa.keys + locais.keys + base.keys).filter(::seguro).toSortedSet()
        painel.itens = caminhos.size.toLong(); painel.feitos = 0
        val remotos: MutableMap<String, No> = HashMap(remotosMapa)
        var falhas = 0
        val sem = Semaphore(PARALELO)
        coroutineScope {
            caminhos.map { p ->
                async(Dispatchers.IO) {
                    sem.withPermit {
                        continuar(pausa)
                        try { reconciliarArquivo(p, locais, remotos, base) }
                        catch (e: ErroPugoti) {
                            val m = e.message ?: "erro"
                            if (erroGeral(m)) throw e
                            synchronized(this@Motor) { falhas++ }; evento("falha", p, m)
                        } finally { synchronized(painel) { painel.feitos++ } }
                    }
                }
            }.awaitAll()
        }
        // Pastas locais novas vão para a nuvem (inclusive vazias).
        for (p in caminhos) if (locais[p]?.pasta == true && p !in remotos && p !in base) pais("$p/.placeholder", remotos)
        val dirs = caminhos.filter { locais[it]?.pasta == true || remotos[it]?.pasta == true || base[it]?.remoto?.pasta == true }
            .sortedByDescending { it.count { c -> c == '/' } }
        for (p in dirs) {
            continuar(pausa)
            val dst = caminhoSeguro(raiz, p); val n = remotos[p]; val b = base[p]
            when {
                dst.isDirectory && n != null -> if (b == null || !b.remoto.mesmo(n)) gravar(p, n, "")
                !dst.isDirectory && n != null -> if (b != null) { excluirRemoto(n); banco.esquecerBase(p) } else { dst.mkdirs(); gravar(p, n, "") }
                dst.isDirectory && n == null -> if (b != null && (dst.list()?.isEmpty() == true)) { guardarLocal(p); banco.esquecerBase(p) }
                else -> banco.esquecerBase(p)
            }
        }
        painel.fase = "sincronizado"; painel.item = ""; painel.ultima = agora()
        painel.erro = if (falhas > 0) "$falhas item(ns) com falha; veja a Atividade" else null
        painel.aoMudar?.invoke()
    }
}
