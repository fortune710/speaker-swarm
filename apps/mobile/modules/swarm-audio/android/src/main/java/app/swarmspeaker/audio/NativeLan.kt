package app.swarmspeaker.audio

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo

/** NSD browse and advertise for `_swarmspeaker._tcp` (same service as the desktop relay). */
class NativeLan(
  context: Context,
  private val onFound: (Map<String, Any>) -> Unit,
  private val onLost: (String) -> Unit,
) {
  private val nsd = context.getSystemService(Context.NSD_SERVICE) as NsdManager
  private var discovery: NsdManager.DiscoveryListener? = null
  private var registration: NsdManager.RegistrationListener? = null
  // resolveService handles one request at a time; queue the rest.
  private val queue = ArrayDeque<NsdServiceInfo>()
  private var resolving = false

  fun browseStart() {
    browseStop()
    val l = object : NsdManager.DiscoveryListener {
      override fun onDiscoveryStarted(serviceType: String) {}
      override fun onDiscoveryStopped(serviceType: String) {}
      override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
      override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
      override fun onServiceFound(info: NsdServiceInfo) {
        synchronized(queue) { queue.addLast(info) }
        next()
      }
      override fun onServiceLost(info: NsdServiceInfo) {
        onLost("${info.serviceName}._swarmspeaker._tcp.local.")
      }
    }
    discovery = l
    nsd.discoverServices("_swarmspeaker._tcp", NsdManager.PROTOCOL_DNS_SD, l)
  }

  fun browseStop() {
    discovery?.let { try { nsd.stopServiceDiscovery(it) } catch (_: IllegalArgumentException) {} }
    discovery = null
    synchronized(queue) { queue.clear() }
  }

  @Suppress("DEPRECATION")
  private fun next() {
    val info = synchronized(queue) {
      if (resolving) return
      queue.removeFirstOrNull()?.also { resolving = true } ?: return
    }
    nsd.resolveService(info, object : NsdManager.ResolveListener {
      override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) = done()
      override fun onServiceResolved(s: NsdServiceInfo) {
        val txt = s.attributes.mapValues { String(it.value ?: ByteArray(0), Charsets.UTF_8) }
        val host = s.host?.hostAddress ?: ""
        onFound(mapOf("fullname" to "${s.serviceName}._swarmspeaker._tcp.local.", "host" to host, "port" to s.port, "txt" to txt))
        done()
      }
      private fun done() {
        synchronized(queue) { resolving = false }
        next()
      }
    })
  }

  fun advertiseStart(code: String, port: Int, txt: Map<String, String>) {
    advertiseStop()
    val info = NsdServiceInfo().apply {
      serviceName = code
      serviceType = "_swarmspeaker._tcp"
      setPort(port)
      txt.forEach { (k, v) -> setAttribute(k, v) }
    }
    val l = object : NsdManager.RegistrationListener {
      override fun onServiceRegistered(i: NsdServiceInfo) {}
      override fun onServiceUnregistered(i: NsdServiceInfo) {}
      override fun onRegistrationFailed(i: NsdServiceInfo, errorCode: Int) {}
      override fun onUnregistrationFailed(i: NsdServiceInfo, errorCode: Int) {}
    }
    registration = l
    nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, l)
  }

  fun advertiseStop() {
    registration?.let { try { nsd.unregisterService(it) } catch (_: IllegalArgumentException) {} }
    registration = null
  }
}
