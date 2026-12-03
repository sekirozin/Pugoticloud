package com.pugotilab.cloud

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** "Compartilhar → Enviar ao Pugoticloud" em qualquer app: escolhe a pasta e põe na fila de envios. */
class CompartilharActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val uris = recebidos(intent)
        val conta = (application as App).conta
        setContent {
            TemaPugoticloud {
                Surface(color = MaterialTheme.colorScheme.background) {
                    when {
                        !conta.conectada -> Column(Modifier.fillMaxSize().padding(28.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                            Text("Entre no app Pugoticloud primeiro.")
                            TextButton({ startActivity(Intent(this@CompartilharActivity, MainActivity::class.java)); finish() }) { Text("Abrir o Pugoticloud") }
                        }
                        uris.isEmpty() -> Column(Modifier.fillMaxSize().padding(28.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                            Text("Nada para enviar."); TextButton({ finish() }) { Text("Fechar") }
                        }
                        else -> TelaArquivos(escolher = { id, nome ->
                            CoroutineScope(Dispatchers.Main).launch {
                                val n = withContext(Dispatchers.IO) { Fila.adicionar(applicationContext, uris, id, nome) }
                                aviso(applicationContext, if (n > 0) "Enviando $n arquivo(s) para $nome" else "Não foi possível ler os arquivos")
                                finish()
                            }
                        }, aoCancelar = { finish() }, textoEscolher = "Enviar ${uris.size} para")
                    }
                }
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun recebidos(i: Intent): List<Uri> = when (i.action) {
        Intent.ACTION_SEND -> listOfNotNull(if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else i.getParcelableExtra(Intent.EXTRA_STREAM))
        Intent.ACTION_SEND_MULTIPLE -> (if (Build.VERSION.SDK_INT >= 33) i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else i.getParcelableArrayListExtra(Intent.EXTRA_STREAM)).orEmpty()
        else -> emptyList()
    }
}
