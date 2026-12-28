package com.github.kr328.clash.service.clash.module

import android.app.Service
import android.net.*
import android.os.Build
import android.os.SystemClock
import androidx.core.content.getSystemService
import com.github.kr328.clash.common.log.Log
import com.github.kr328.clash.core.Clash
import com.github.kr328.clash.service.util.asSocketAddressText
import com.github.kr328.clash.service.util.ProxyTrafficNetwork
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.net.InetAddress
import java.util.concurrent.ConcurrentHashMap

class NetworkObserveModule(service: Service) : Module<Network?>(service) {
    private val connectivity = service.getSystemService<ConnectivityManager>()!!
    private val networks: Channel<Network?> = Channel(Channel.CONFLATED)
    @Volatile private var observing = false
    private val request = NetworkRequest.Builder().apply {
        addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
        addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            addCapability(NetworkCapabilities.NET_CAPABILITY_FOREGROUND)
        }
        addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED)
    }.build()

    private data class NetworkInfo(
        @Volatile var losingMs: Long = 0,
        @Volatile var link: LinkProperties? = null,
        @Volatile var capabilities: NetworkCapabilities? = null,
    ) {
        val validated: Boolean get() = Build.VERSION.SDK_INT < 23 ||
            capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        val suspended: Boolean get() = Build.VERSION.SDK_INT >= 28 &&
            capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_SUSPENDED) == false

        fun priority(): Int = ProxyTrafficNetwork.priority(capabilities) +
            (if (losingMs > SystemClock.elapsedRealtime() || suspended) 200 else 0) +
            (if (validated) 0 else 100)
    }

    private val networkInfos = ConcurrentHashMap<Network, NetworkInfo>()

    // A renewed lease or a newly validated uplink may have the very same DNS addresses.
    private data class Uplink(
        val network: Network,
        val dns: List<InetAddress>,
        val addresses: List<LinkAddress>,
        val validated: Boolean,
        val suspended: Boolean,
        val type: Int,
    )
    private var current: Uplink? = null

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            if (!observing) return
            // Since Android 8 the framework supplies both snapshots in the following callbacks.
            val info = NetworkInfo()
            if (Build.VERSION.SDK_INT < 26) {
                info.link = runCatching { connectivity.getLinkProperties(network) }.getOrNull()
                info.capabilities = runCatching { connectivity.getNetworkCapabilities(network) }.getOrNull()
            }
            networkInfos[network] = info
            updateUplink()
        }

        override fun onLosing(network: Network, maxMsToLive: Int) {
            if (!observing) return
            networkInfos[network]?.losingMs = SystemClock.elapsedRealtime() + maxMsToLive
            updateUplink()
        }

        override fun onLost(network: Network) {
            if (!observing) return
            networkInfos.remove(network)
            updateUplink()
        }

        override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
            if (!observing) return
            networkInfos[network]?.link = linkProperties
            updateUplink()
        }

        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
            if (!observing) return
            networkInfos[network]?.capabilities = capabilities
            updateUplink()
        }

        override fun onUnavailable() {
            if (!observing) return
            networkInfos.clear()
            updateUplink()
        }
    }

    private fun register(): Boolean {
        Log.i("NetworkObserve start register")
        return try {
            connectivity.registerNetworkCallback(request, callback)

            true
        } catch (e: Exception) {
            Log.w("NetworkObserve register failed", e)

            false
        }
    }

    private fun unregister(): Boolean {
        Log.i("NetworkObserve start unregister")
        try {
            connectivity.unregisterNetworkCallback(callback)
        } catch (e: Exception) {
            Log.w("NetworkObserve unregister failed", e)
        }

        return false
    }

    @Synchronized
    private fun updateUplink() {
        if (!observing) return
        val selected = networkInfos.asSequence()
            .filter { ProxyTrafficNetwork.isUnderlying(it.value.capabilities) }
            .minByOrNull { it.value.priority() }
        val next = selected?.let { (network, info) ->
            val link = info.link
            Uplink(network, link?.dnsServers.orEmpty(), link?.linkAddresses.orEmpty(),
                info.validated, info.suspended, ProxyTrafficNetwork.typeOf(info.capabilities))
        }
        if (current == next) return
        current = next
        Clash.setTrafficNetwork(next?.type ?: Clash.TRAFFIC_NETWORK_OTHER)
        Clash.notifyDnsChanged(next?.dns.orEmpty().map { it.asSocketAddressText(53) })
        networks.trySend(next?.network)
    }

    override suspend fun run() {
        observing = true
        try {
            while (!register()) delay(10_000)
            for (network in networks) enqueueEvent(network)
        } finally {
            synchronized(this) { observing = false }
            withContext(NonCancellable) {
                unregister()
                networkInfos.clear()
                Clash.setTrafficNetwork(Clash.TRAFFIC_NETWORK_OTHER)

                Log.i("NetworkObserve dns = []")
                Clash.notifyDnsChanged(emptyList())
            }
        }
    }
}
