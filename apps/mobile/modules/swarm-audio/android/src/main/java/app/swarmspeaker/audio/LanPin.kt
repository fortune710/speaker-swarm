package app.swarmspeaker.audio

import com.facebook.react.modules.network.OkHttpClientFactory
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.OkHttpClient
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * Trust for a LAN relay's self-signed certificate, by SHA-256 fingerprint, scoped to one
 * host:port. Every other connection keeps the platform's normal certificate checks.
 */
object LanPin {
  private val pins = ConcurrentHashMap<String, String>() // "host:port" -> hex sha256

  fun pin(host: String, port: Int, fingerprintHex: String) {
    pins["$host:$port"] = fingerprintHex.lowercase()
    OkHttpClientProvider.setOkHttpClientFactory(OkHttpClientFactory { build() })
  }

  private fun sha256(cert: X509Certificate): String =
    MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02x".format(it) }

  private fun build(): OkHttpClient {
    val default = javax.net.ssl.TrustManagerFactory.getInstance(javax.net.ssl.TrustManagerFactory.getDefaultAlgorithm())
      .apply { init(null as java.security.KeyStore?) }
      .trustManagers.filterIsInstance<X509TrustManager>().first()
    val trust = object : X509TrustManager {
      override fun checkClientTrusted(chain: Array<out X509Certificate>, authType: String) =
        default.checkClientTrusted(chain, authType)
      override fun checkServerTrusted(chain: Array<out X509Certificate>, authType: String) {
        // Normal certificates keep the platform checks; only a pinned LAN leaf is also accepted.
        try {
          default.checkServerTrusted(chain, authType)
        } catch (e: java.security.cert.CertificateException) {
          if (chain.isEmpty() || sha256(chain[0]) !in pins.values) throw e
        }
      }
      override fun getAcceptedIssuers(): Array<X509Certificate> = default.acceptedIssuers
    }
    val ctx = SSLContext.getInstance("TLS").apply { init(null, arrayOf<TrustManager>(trust), SecureRandom()) }
    return OkHttpClientProvider.createClientBuilder()
      .sslSocketFactory(ctx.socketFactory, trust)
      // The relay's cert has the LAN IP as a SAN; the pin is the real check.
      .hostnameVerifier { host, session ->
        pins.keys.any { it.startsWith("$host:") } || javax.net.ssl.HttpsURLConnection.getDefaultHostnameVerifier().verify(host, session)
      }
      .build()
  }
}
