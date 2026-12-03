package com.pugotilab.cloud

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.pugotilab.cloud.motor.Autorizacao
import com.pugotilab.cloud.motor.ErroPugoti
import com.pugotilab.cloud.motor.No
import com.pugotilab.cloud.motor.Servidor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

// ---------- tema (mesmas cores do app desktop) ----------

val Fundo = Color(0xFF15131C); val Fundo2 = Color(0xFF1C1A25); val Fundo3 = Color(0xFF24212F)
val Borda = Color(0xFF2F2B3D); val Texto2 = Color(0xFFA9A3B8); val Texto3 = Color(0xFF7B7590)
val Roxo = Color(0xFF5B21B6); val RoxoClaro = Color(0xFFA78BFA); val Verde = Color(0xFF4ADE80); val Amarelo = Color(0xFFFBBF24); val Vermelho = Color(0xFFF87171)

@Composable
fun TemaPugoticloud(conteudo: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = RoxoClaro, onPrimary = Color(0xFF1B0B3A), primaryContainer = Roxo, onPrimaryContainer = Color.White,
            background = Fundo, surface = Fundo, surfaceVariant = Fundo3, surfaceContainer = Fundo2, surfaceContainerHigh = Fundo3,
            onBackground = Color(0xFFECE9F3), onSurface = Color(0xFFECE9F3), onSurfaceVariant = Texto2, outline = Borda,
            secondaryContainer = Color(0xFF2A2142), onSecondaryContainer = RoxoClaro, error = Vermelho,
        ),
        content = conteudo,
    )
}

fun aviso(c: Context, t: String) = Toast.makeText(c, t, Toast.LENGTH_LONG).show()

fun tamanho(b: Long): String {
    val u = listOf("B", "KB", "MB", "GB", "TB"); var v = b.toDouble(); var i = 0
    while (v >= 1024 && i < u.size - 1) { v /= 1024; i++ }
    return if (i == 0) "$b B" else "%.1f %s".format(v, u[i])
}

private fun icone(n: No) = when {
    n.pasta -> R.drawable.ic_pasta
    (n.mime ?: "").startsWith("image/") -> R.drawable.ic_imagem
    (n.mime ?: "").startsWith("video/") -> R.drawable.ic_video
    (n.mime ?: "").startsWith("audio/") -> R.drawable.ic_audio
    else -> R.drawable.ic_arquivo
}
private fun corIcone(n: No) = when (icone(n)) {
    R.drawable.ic_pasta -> Color(0xFFE8A33D); R.drawable.ic_imagem -> Color(0xFF2FA36B)
    R.drawable.ic_video -> Color(0xFFD9485F); R.drawable.ic_audio -> Color(0xFF9B59D0)
    else -> if (n.nome.endsWith(".pdf", true)) Color(0xFFE0483E) else Color(0xFF6D93FF)
}

// ---------- entrar ----------

@Composable
fun TelaEntrar(aoConectar: () -> Unit) {
    val c = LocalContext.current; val conta = (c.applicationContext as App).conta
    val escopo = rememberCoroutineScope(); val area = LocalClipboardManager.current
    var nome by remember { mutableStateOf("${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}".take(60)) }
    var endereco by remember { mutableStateOf("https://cloud.pugotilab.com") }
    var outro by remember { mutableStateOf(false) }
    var ocupado by remember { mutableStateOf(false) }
    var erro by remember { mutableStateOf<String?>(null) }
    var pendente by remember { mutableStateOf<Pair<Servidor, Autorizacao>?>(null) }

    fun abrir(link: String) = runCatching { CustomTabsIntent.Builder().build().launchUrl(c, Uri.parse(link)) }
        .onFailure { runCatching { c.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link))) } }

    LaunchedEffect(pendente) {
        val (s, a) = pendente ?: return@LaunchedEffect
        while (true) {
            delay(a.intervalo.coerceIn(3, 30) * 1000)
            if (System.currentTimeMillis() >= a.expiraEm) { erro = "A autorização expirou. Tente de novo."; pendente = null; break }
            try {
                val (estado, token) = withContext(Dispatchers.IO) { s.consultarLogin(a) }
                if (estado == "autorizado" && token != null) {
                    val perfil = withContext(Dispatchers.IO) { s.perfil(token) }
                    conta.salvar(Configuracao(s.url.toString(), perfil, nome.trim()), token)
                    aoConectar(); break
                }
                if (estado == "negado") { erro = "A conexão foi recusada no navegador."; pendente = null; break }
            } catch (e: ErroPugoti) { erro = e.message }
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(28.dp), verticalArrangement = Arrangement.Center) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(painterResource(R.drawable.ic_notificacao), null, tint = Color.White, modifier = Modifier.size(40.dp).clip(CircleShape).background(Roxo).padding(8.dp))
            Spacer(Modifier.width(10.dp)); Text("pugoticloud", fontWeight = FontWeight.Bold, fontSize = 20.sp)
        }
        Spacer(Modifier.height(26.dp))
        Text("Seus arquivos, no celular", fontSize = 24.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        Text("Entre para ver o que está no Pugoticloud, enviar fotos e arquivos e, se quiser, sincronizar pastas.", color = Texto2)
        Spacer(Modifier.height(22.dp))
        val p = pendente
        if (p == null) {
            OutlinedTextField(nome, { nome = it }, label = { Text("Nome deste aparelho") }, singleLine = true, modifier = Modifier.fillMaxWidth(), enabled = !ocupado)
            TextButton({ outro = !outro }) { Text(if (outro) "Usar o servidor padrão" else "Outro servidor", color = Texto3) }
            if (outro) OutlinedTextField(endereco, { endereco = it }, label = { Text("Endereço do servidor") }, singleLine = true, modifier = Modifier.fillMaxWidth(), enabled = !ocupado)
            Spacer(Modifier.height(12.dp))
            Button(onClick = {
                erro = null; ocupado = true
                escopo.launch {
                    try {
                        val s = Servidor(if (outro) endereco else "https://cloud.pugotilab.com", hostsLocais = Conta.HOSTS_LOCAIS)
                        val a = withContext(Dispatchers.IO) { s.descobrir(exigirLogin = s.url.host !in Conta.HOSTS_LOCAIS); s.iniciarLogin(nome.trim().ifBlank { "Android" }) }
                        pendente = s to a; abrir(s.paginaDeAutorizacao(a))
                    } catch (e: ErroPugoti) { erro = e.message } finally { ocupado = false }
                }
            }, enabled = !ocupado && nome.isNotBlank(), modifier = Modifier.fillMaxWidth().height(50.dp), colors = ButtonDefaults.buttonColors(containerColor = Roxo, contentColor = Color.White)) {
                Text(if (ocupado) "Conectando…" else "Entrar com a conta Pugotilab")
            }
        } else {
            val (s, a) = p; val link = s.paginaDeAutorizacao(a)
            Card(colors = CardDefaults.cardColors(containerColor = Color(0xFF2A2142)), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(18.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("Confirme este código no navegador", color = Texto2, fontSize = 13.sp)
                    Text(a.codigo, fontSize = 30.sp, fontFamily = FontFamily.Monospace, letterSpacing = 4.sp, modifier = Modifier.padding(6.dp))
                    Text("Aguardando autorização…", color = Texto2, fontSize = 13.sp)
                }
            }
            Spacer(Modifier.height(10.dp))
            OutlinedButton({ abrir(link) }, modifier = Modifier.fillMaxWidth()) { Text("Abrir o navegador de novo") }
            Spacer(Modifier.height(8.dp))
            Text("Se o navegador não abrir, copie este link:", color = Texto3, fontSize = 12.sp)
            SelectionContainer { Text(link, color = Texto2, fontSize = 12.sp, fontFamily = FontFamily.Monospace) }
            TextButton({ area.setText(AnnotatedString(link)); aviso(c, "Link copiado") }) { Text("Copiar link") }
            TextButton({ pendente = null }) { Text("Cancelar", color = Texto3) }
        }
        erro?.let { Spacer(Modifier.height(12.dp)); Text(it, color = Vermelho) }
        Spacer(Modifier.height(18.dp))
        Text("A senha é digitada só no navegador; este app nunca a vê.", color = Texto3, fontSize = 12.sp)
    }
}

// ---------- arquivos ----------

/**
 * Navegador de pastas da nuvem. Com [escolher], vira seletor de pasta (Compartilhar, escolher pastas para
 * sincronizar): mostra só pastas e um botão "Escolher esta pasta".
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TelaArquivos(escolher: ((id: String, nome: String) -> Unit)? = null, aoCancelar: (() -> Unit)? = null, textoEscolher: String = "Escolher esta pasta") {
    val c = LocalContext.current; val conta = (c.applicationContext as App).conta
    val config = conta.config ?: return; val token = conta.token ?: return
    val escopo = rememberCoroutineScope()
    var caminho by remember { mutableStateOf(listOf(config.perfil.raizId to "Meus arquivos")) }
    var itens by remember { mutableStateOf<List<No>>(emptyList()) }
    var carregando by remember { mutableStateOf(true) }
    var erro by remember { mutableStateOf<String?>(null) }
    var recarga by remember { mutableIntStateOf(0) }
    var menuDe by remember { mutableStateOf<No?>(null) }
    var novaPasta by remember { mutableStateOf(false) }
    var excluir by remember { mutableStateOf<No?>(null) }
    var abrindo by remember { mutableStateOf<String?>(null) }
    val (pastaId, pastaNome) = caminho.last()

    LaunchedEffect(pastaId, recarga) {
        carregando = true; erro = null
        try {
            val todos = ArrayList<No>(); var cursor: String? = null
            do { val p = withContext(Dispatchers.IO) { conta.servidor().listar(token, pastaId, cursor) }; todos += p.itens; cursor = p.proximo } while (cursor != null && todos.size < 5000)
            itens = if (escolher != null) todos.filter { it.pasta } else todos
        } catch (e: ErroPugoti) { erro = e.message } finally { carregando = false }
    }
    BackHandler(enabled = caminho.size > 1) { caminho = caminho.dropLast(1) }

    val enviar = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        escopo.launch {
            val n = withContext(Dispatchers.IO) { Fila.adicionar(c, uris, pastaId, pastaNome) }
            aviso(c, if (n > 0) "Enviando $n arquivo(s) para $pastaNome" else "Não foi possível ler os arquivos")
        }
    }

    fun baixarPara(n: No, acao: (File) -> Unit) {
        abrindo = n.nome
        escopo.launch {
            try {
                val f = withContext(Dispatchers.IO) { baixarCache(c, n) }
                acao(f)
            } catch (e: Exception) { aviso(c, "Não foi possível baixar: ${e.message}") } finally { abrindo = null }
        }
    }

    Scaffold(
        contentWindowInsets = if (escolher != null) WindowInsets.systemBars else WindowInsets(0, 0, 0, 0),
        topBar = {
            TopAppBar(
                title = { Column { Text(if (caminho.size == 1) "Meus arquivos" else pastaNome, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (caminho.size > 1) Text(caminho.dropLast(1).joinToString(" › ") { it.second }, fontSize = 12.sp, color = Texto3, maxLines = 1, overflow = TextOverflow.Ellipsis) } },
                navigationIcon = {
                    if (caminho.size > 1) IconButton({ caminho = caminho.dropLast(1) }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Voltar") }
                    else if (aoCancelar != null) IconButton(aoCancelar) { Icon(Icons.Default.Close, "Cancelar") }
                },
                actions = {
                    if (escolher == null) IconButton({ novaPasta = true }) { Icon(painterResource(R.drawable.ic_nova_pasta), "Nova pasta") }
                    IconButton({ recarga++ }) { Icon(Icons.Default.Refresh, "Atualizar") }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Fundo2),
            )
        },
        floatingActionButton = {
            if (escolher == null) ExtendedFloatingActionButton(
                onClick = { enviar.launch(arrayOf("*/*")) }, containerColor = Roxo, contentColor = Color.White,
                icon = { Icon(painterResource(R.drawable.ic_enviar), null) }, text = { Text("Enviar") })
        },
        bottomBar = {
            if (escolher != null) Surface(color = Fundo2, modifier = Modifier.navigationBarsPadding()) {
                Button({ escolher(pastaId, if (caminho.size == 1) "Meus arquivos" else pastaNome) }, modifier = Modifier.fillMaxWidth().padding(14.dp).height(48.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Roxo, contentColor = Color.White)) { Text("$textoEscolher: ${if (caminho.size == 1) "Meus arquivos" else pastaNome}", maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
        },
    ) { pad ->
        Box(Modifier.padding(pad).fillMaxSize()) {
            when {
                carregando && itens.isEmpty() -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = RoxoClaro)
                erro != null -> Column(Modifier.align(Alignment.Center).padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Default.Warning, null, tint = Amarelo); Spacer(Modifier.height(8.dp)); Text(erro!!, color = Texto2)
                    TextButton({ recarga++ }) { Text("Tentar de novo") }
                }
                itens.isEmpty() -> Text(if (escolher != null) "Nenhuma subpasta aqui." else "Esta pasta está vazia.", color = Texto3, modifier = Modifier.align(Alignment.Center))
                else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 90.dp)) {
                    items(itens, key = { it.id }) { n ->
                        Row(Modifier.fillMaxWidth().clickable {
                            if (n.pasta) caminho = caminho + (n.id to n.nome)
                            else baixarPara(n) { abrirArquivo(c, it, n) }
                        }.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(40.dp).clip(RoundedCornerShape(10.dp)).background(corIcone(n).copy(alpha = 0.14f)), contentAlignment = Alignment.Center) {
                                Icon(painterResource(icone(n)), null, tint = corIcone(n), modifier = Modifier.size(22.dp))
                            }
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(n.nome, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
                                Text(if (n.pasta) "Pasta" else tamanho(n.tamanho) + (n.modificadoEm?.let { " · " + relativo(it / 1000) } ?: ""), color = Texto3, fontSize = 12.sp)
                            }
                            if (escolher == null) Box {
                                IconButton({ menuDe = n }) { Icon(Icons.Default.MoreVert, "Opções", tint = Texto2) }
                                DropdownMenu(expanded = menuDe == n, onDismissRequest = { menuDe = null }) {
                                    if (!n.pasta) {
                                        DropdownMenuItem({ Text("Baixar") }, { menuDe = null; baixarPara(n) { salvarEmDownloads(c, it, n) } }, leadingIcon = { Icon(painterResource(R.drawable.ic_baixar), null) })
                                        DropdownMenuItem({ Text("Compartilhar") }, { menuDe = null; baixarPara(n) { compartilhar(c, it, n) } }, leadingIcon = { Icon(Icons.Default.Share, null) })
                                    }
                                    DropdownMenuItem({ Text("Excluir") }, { menuDe = null; excluir = n }, leadingIcon = { Icon(Icons.Default.Delete, null) })
                                }
                            }
                        }
                    }
                }
            }
            abrindo?.let {
                Surface(Modifier.align(Alignment.BottomCenter).padding(bottom = 90.dp), shape = RoundedCornerShape(12.dp), color = Fundo3) {
                    Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = RoxoClaro); Spacer(Modifier.width(10.dp)); Text("Baixando $it…")
                    }
                }
            }
        }
    }

    if (novaPasta) {
        var nome by remember { mutableStateOf("") }
        AlertDialog(onDismissRequest = { novaPasta = false }, title = { Text("Nova pasta") },
            text = { OutlinedTextField(nome, { nome = it }, singleLine = true, label = { Text("Nome") }) },
            confirmButton = { TextButton({
                novaPasta = false
                escopo.launch { try { withContext(Dispatchers.IO) { conta.servidor().criarPasta(token, pastaId, nome.trim()) }; recarga++ } catch (e: ErroPugoti) { aviso(c, e.message ?: "Erro") } }
            }, enabled = nome.isNotBlank()) { Text("Criar") } },
            dismissButton = { TextButton({ novaPasta = false }) { Text("Cancelar") } })
    }
    excluir?.let { n ->
        AlertDialog(onDismissRequest = { excluir = null }, title = { Text("Excluir “${n.nome}”?") },
            text = { Text("Vai para a lixeira do Pugoticloud (dá para restaurar pela web).") },
            confirmButton = { TextButton({
                excluir = null
                escopo.launch { try { withContext(Dispatchers.IO) { conta.servidor().excluir(token, listOf(n.id)) }; recarga++ } catch (e: ErroPugoti) { aviso(c, e.message ?: "Erro") } }
            }) { Text("Excluir", color = Vermelho) } },
            dismissButton = { TextButton({ excluir = null }) { Text("Cancelar") } })
    }
}

/** Baixa a versão atual para o cache do app (reaproveita se a mesma versão já estiver lá). */
fun baixarCache(c: Context, n: No): File {
    val conta = (c.applicationContext as App).conta
    val dir = File(c.cacheDir, "abertos/${n.id}-${n.versaoId}").apply { mkdirs() }
    val f = File(dir, n.nome.replace('/', '_'))
    if (f.isFile && f.length() == n.tamanho) return f
    val tmp = File(dir, ".parcial")
    conta.servidor().abrirConteudo(conta.token!!, n.id, n.versaoId).use { r -> r.body!!.byteStream().use { e -> tmp.outputStream().use { e.copyTo(it) } } }
    if (!tmp.renameTo(f)) throw ErroPugoti("Não foi possível salvar o arquivo")
    return f
}

private fun mimeDe(n: No) = n.mime ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(n.nome.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
private fun uriDe(c: Context, f: File) = FileProvider.getUriForFile(c, "${c.packageName}.arquivos", f)

fun abrirArquivo(c: Context, f: File, n: No) {
    val i = Intent(Intent.ACTION_VIEW).setDataAndType(uriDe(c, f), mimeDe(n)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    runCatching { c.startActivity(Intent.createChooser(i, "Abrir com")) }.onFailure { aviso(c, "Nenhum app para abrir este tipo de arquivo") }
}

fun compartilhar(c: Context, f: File, n: No) {
    val i = Intent(Intent.ACTION_SEND).setType(mimeDe(n)).putExtra(Intent.EXTRA_STREAM, uriDe(c, f)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    c.startActivity(Intent.createChooser(i, "Compartilhar ${n.nome}"))
}

fun salvarEmDownloads(c: Context, f: File, n: No) {
    try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val v = ContentValues().apply { put(MediaStore.Downloads.DISPLAY_NAME, n.nome); put(MediaStore.Downloads.MIME_TYPE, mimeDe(n)) }
            val uri = c.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v) ?: throw ErroPugoti("sem acesso a Downloads")
            c.contentResolver.openOutputStream(uri)!!.use { o -> f.inputStream().use { it.copyTo(o) } }
        } else {
            val d = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).apply { mkdirs() }
            f.copyTo(File(d, n.nome), overwrite = false)
        }
        aviso(c, "${n.nome} salvo em Downloads")
    } catch (e: Exception) { aviso(c, "Não foi possível salvar: ${e.message}") }
}

// ---------- sincronização ----------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TelaSincronizacao(aoEscolherPasta: () -> Unit) {
    val c = LocalContext.current; val app = c.applicationContext as App; val conta = app.conta
    val versao by Sincronizacao.versao.collectAsState()
    var config by remember { mutableStateOf(conta.config!!) }
    val eventosAtuais = remember(versao) { Sincronizacao.painel.atividade() }
    var permissao by remember { mutableStateOf(Sincronizacao.temPermissao(c)) }
    val pedirLegado = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { permissao = Sincronizacao.temPermissao(c) }
    // Volta das configurações do sistema: confere a permissão de novo.
    val dono = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(dono) {
        val o = androidx.lifecycle.LifecycleEventObserver { _, e -> if (e == androidx.lifecycle.Lifecycle.Event.ON_RESUME) { permissao = Sincronizacao.temPermissao(c); config = conta.config ?: config } }
        dono.lifecycle.addObserver(o); onDispose { dono.lifecycle.removeObserver(o) }
    }
    fun mudar(nova: Configuracao) { config = nova; conta.salvar(nova); Agenda.periodica(c); if (nova.modo != Modo.NENHUMA) Agenda.agora(c) }

    Scaffold(contentWindowInsets = WindowInsets(0, 0, 0, 0), topBar = { TopAppBar(title = { Text("Sincronização") }, colors = TopAppBarDefaults.topAppBarColors(containerColor = Fundo2)) }) { pad ->
        LazyColumn(Modifier.padding(pad).fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                val (titulo, detalhe) = remember(versao, config) { Sincronizacao.resumo(c) }
                Card(colors = CardDefaults.cardColors(containerColor = Fundo2)) {
                    Column(Modifier.padding(16.dp).fillMaxWidth()) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(painterResource(if (Sincronizacao.rodando) R.drawable.ic_sincronizar else if (Sincronizacao.painel.fase == "erro") R.drawable.ic_notificacao else R.drawable.ic_nuvem_ok), null,
                                tint = Color.White, modifier = Modifier.size(44.dp).clip(CircleShape).background(Roxo).padding(10.dp))
                            Spacer(Modifier.width(14.dp))
                            Column(Modifier.weight(1f)) {
                                Text(titulo, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                                detalhe.lines().filter { it.isNotBlank() }.forEach { Text(it, color = Texto2, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                            }
                        }
                        val p = Sincronizacao.painel
                        if (Sincronizacao.rodando && p.itens > 0) { Spacer(Modifier.height(10.dp)); LinearProgressIndicator({ p.feitos.toFloat() / p.itens }, Modifier.fillMaxWidth(), color = RoxoClaro, trackColor = Fundo3) }
                        if (config.modo != Modo.NENHUMA) Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button({ Sincronizacao.pausa.set(false); Agenda.agora(c); aviso(c, "Sincronizando…") }, enabled = !Sincronizacao.rodando,
                                colors = ButtonDefaults.buttonColors(containerColor = Roxo, contentColor = Color.White)) { Text("Sincronizar agora") }
                            OutlinedButton({ Sincronizacao.pausa.set(!Sincronizacao.pausa.get()); config = config.copy() }) { Text(if (Sincronizacao.pausa.get()) "Retomar" else "Pausar") }
                        }
                    }
                }
            }
            if (config.modo != Modo.NENHUMA && !permissao) item {
                Card(colors = CardDefaults.cardColors(containerColor = Color(0xFF3B2A12))) {
                    Column(Modifier.padding(16.dp)) {
                        Text("Permita o acesso aos arquivos", fontWeight = FontWeight.SemiBold, color = Amarelo)
                        Text("A pasta Pugoticloud fica no armazenamento interno, visível para outros apps. O Android pede essa permissão uma vez.", color = Texto2, fontSize = 13.sp)
                        TextButton({
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                                runCatching { c.startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:${c.packageName}"))) }
                                    .onFailure { c.startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)) }
                            } else pedirLegado.launch(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        }) { Text("Abrir permissão") }
                    }
                }
            }
            item {
                Text("O que sincronizar", color = Texto3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 6.dp, start = 4.dp))
                Card(colors = CardDefaults.cardColors(containerColor = Fundo2)) {
                    Column {
                        listOf(Modo.NENHUMA to ("Nada" to "Só navegar e enviar; nada fica guardado no celular"),
                               Modo.PASTAS to ("Pastas escolhidas" to "Só as pastas que você escolher, com as subpastas"),
                               Modo.TUDO to ("Tudo" to "Todos os arquivos da nuvem na pasta Pugoticloud")).forEach { (m, t) ->
                            Row(Modifier.fillMaxWidth().clickable { mudar(config.copy(modo = m)) }.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                RadioButton(config.modo == m, { mudar(config.copy(modo = m)) })
                                Column { Text(t.first); Text(t.second, color = Texto3, fontSize = 12.sp) }
                            }
                        }
                    }
                }
            }
            if (config.modo == Modo.PASTAS) {
                item { Text("Pastas escolhidas", color = Texto3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 6.dp, start = 4.dp)) }
                items(config.pastas, key = { it.id }) { p ->
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Fundo2).padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(painterResource(R.drawable.ic_pasta), null, tint = Color(0xFFE8A33D)); Spacer(Modifier.width(10.dp))
                        Text(p.nome, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        IconButton({ mudar(config.copy(pastas = config.pastas - p)) }) { Icon(Icons.Default.Close, "Remover", tint = Texto2) }
                    }
                }
                item { OutlinedButton(aoEscolherPasta, Modifier.fillMaxWidth()) { Icon(Icons.Default.Add, null); Spacer(Modifier.width(6.dp)); Text("Adicionar pasta") } }
            }
            if (config.modo != Modo.NENHUMA) item {
                Text("Pasta no celular: ${Sincronizacao.pastaLocal().path.replace(Environment.getExternalStorageDirectory().path, "Armazenamento interno")}\nEm segundo plano, sincroniza só no Wi‑Fi.", color = Texto3, fontSize = 12.sp, modifier = Modifier.padding(4.dp))
            }
            val eventos = eventosAtuais
            if (eventos.isNotEmpty()) {
                item { Text("Atividade", color = Texto3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 6.dp, start = 4.dp)) }
                items(eventos.take(60)) { e ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                        val cor = when (e.tipo) { "enviado", "baixado" -> Verde; "conflito", "falha" -> Amarelo; "excluido", "preservado" -> Vermelho; else -> Texto2 }
                        Column(Modifier.weight(1f)) {
                            Text(if (e.caminho.isNotEmpty()) e.caminho.substringAfterLast('/') else e.texto, maxLines = 2, overflow = TextOverflow.Ellipsis, fontSize = 14.sp)
                            Text(buildString { append(when (e.tipo) { "enviado" -> "Enviado"; "baixado" -> "Baixado"; "excluido" -> "Apagado"; "conflito" -> "Conflito"; "falha" -> "Não sincronizado"; "ignorado" -> "Ignorado"; "preservado" -> "Apagado na nuvem"; else -> "Aviso" })
                                if (e.caminho.contains('/')) append(" · " + e.caminho.substringBeforeLast('/'))
                                if (e.tipo !in setOf("enviado", "baixado") && e.caminho.isNotEmpty()) append(" · " + e.texto) }, color = cor, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        Text(relativo(e.quando), color = Texto3, fontSize = 11.sp)
                    }
                }
            }
        }
    }
}

// ---------- conta ----------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TelaConta(aoSair: () -> Unit) {
    val c = LocalContext.current; val conta = (c.applicationContext as App).conta; val cfg = conta.config ?: return
    var confirmar by remember { mutableStateOf(false) }
    Scaffold(contentWindowInsets = WindowInsets(0, 0, 0, 0), topBar = { TopAppBar(title = { Text("Conta") }, colors = TopAppBarDefaults.topAppBarColors(containerColor = Fundo2)) }) { pad ->
        Column(Modifier.padding(pad).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Card(colors = CardDefaults.cardColors(containerColor = Fundo2)) {
                Row(Modifier.padding(16.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(48.dp).clip(CircleShape).background(Roxo), contentAlignment = Alignment.Center) { Text(cfg.perfil.nome.take(1).uppercase(), fontWeight = FontWeight.Bold, fontSize = 20.sp, color = Color.White) }
                    Spacer(Modifier.width(14.dp))
                    Column { Text(cfg.perfil.nome, fontWeight = FontWeight.SemiBold, fontSize = 16.sp); Text("@${cfg.perfil.login} · ${cfg.servidor.removePrefix("https://").trimEnd('/')}", color = Texto3, fontSize = 13.sp) }
                }
            }
            Card(colors = CardDefaults.cardColors(containerColor = Fundo2)) {
                Column(Modifier.padding(16.dp)) {
                    Text("Este aparelho", color = Texto3, fontSize = 12.sp); Text(cfg.aparelho)
                    Spacer(Modifier.height(10.dp))
                    Text("Abrir na web", color = Texto3, fontSize = 12.sp)
                    TextButton({ runCatching { CustomTabsIntent.Builder().build().launchUrl(c, Uri.parse(cfg.servidor)) } }, contentPadding = PaddingValues(0.dp)) { Text(cfg.servidor) }
                }
            }
            OutlinedButton({ confirmar = true }, Modifier.fillMaxWidth(), colors = ButtonDefaults.outlinedButtonColors(contentColor = Vermelho)) { Text("Desconectar esta conta") }
            Text("Pugoticloud para Android · versão beta", color = Texto3, fontSize = 12.sp, modifier = Modifier.padding(4.dp))
        }
    }
    if (confirmar) AlertDialog(onDismissRequest = { confirmar = false }, title = { Text("Desconectar?") },
        text = { Text("Os arquivos da pasta Pugoticloud continuam no celular; só param de sincronizar.") },
        confirmButton = { TextButton({ confirmar = false; conta.sair(); Agenda.periodica(c); aoSair() }) { Text("Desconectar", color = Vermelho) } },
        dismissButton = { TextButton({ confirmar = false }) { Text("Cancelar") } })
}
