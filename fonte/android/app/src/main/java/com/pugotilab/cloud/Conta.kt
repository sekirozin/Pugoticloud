package com.pugotilab.cloud

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.pugotilab.cloud.motor.JSON
import com.pugotilab.cloud.motor.Perfil
import com.pugotilab.cloud.motor.Servidor
import kotlinx.serialization.Serializable
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Token cifrado com uma chave AES do Android Keystore (não sai do aparelho; some se o app for desinstalado). */
object Cofre {
    private const val APELIDO = "pugoticloud-sessao"

    private fun chave(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(APELIDO, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(KeyGenParameterSpec.Builder(APELIDO, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return g.generateKey()
    }

    fun cifrar(texto: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, chave()) }
        val dados = c.doFinal(texto.toByteArray())
        return Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(dados, Base64.NO_WRAP)
    }

    fun decifrar(s: String): String? = runCatching {
        val (iv, dados) = s.split(":").map { Base64.decode(it, Base64.NO_WRAP) }
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, chave(), GCMParameterSpec(128, iv)) }
        String(c.doFinal(dados))
    }.getOrNull()
}

@Serializable
data class PastaEscolhida(val id: String, val nome: String)

/** O que sincronizar: nada (só navegar e enviar), tudo, ou as pastas escolhidas. */
@Serializable
enum class Modo { NENHUMA, TUDO, PASTAS }

@Serializable
data class Configuracao(
    val servidor: String,
    val perfil: Perfil,
    val aparelho: String,
    val modo: Modo = Modo.NENHUMA,
    val pastas: List<PastaEscolhida> = emptyList(),
)

/** Conta conectada e preferências, em SharedPreferences (o token vai cifrado pelo [Cofre]). */
class Conta(contexto: Context) {
    private val prefs = contexto.getSharedPreferences("conta", Context.MODE_PRIVATE)

    @Volatile var config: Configuracao? = prefs.getString("config", null)?.let { runCatching { JSON.decodeFromString(Configuracao.serializer(), it) }.getOrNull() }
        private set
    @Volatile var token: String? = prefs.getString("token", null)?.let { Cofre.decifrar(it) }
        private set

    val conectada get() = config != null && token != null
    fun servidor() = Servidor(config!!.servidor, hostsLocais = HOSTS_LOCAIS)

    fun salvar(c: Configuracao, novoToken: String? = null) {
        config = c
        val e = prefs.edit().putString("config", JSON.encodeToString(Configuracao.serializer(), c))
        if (novoToken != null) { token = novoToken; e.putString("token", Cofre.cifrar(novoToken)) }
        e.apply()
    }

    fun sair() { config = null; token = null; prefs.edit().clear().apply() }

    companion object {
        /** HTTP só para o servidor de desenvolvimento (emulador → computador). */
        val HOSTS_LOCAIS = if (BuildConfig.DEBUG) setOf("10.0.2.2", "localhost", "127.0.0.1") else emptySet()
    }
}
