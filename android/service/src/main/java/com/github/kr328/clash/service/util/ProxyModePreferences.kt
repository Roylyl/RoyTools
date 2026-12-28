package com.github.kr328.clash.service.util

import android.content.Context
import com.github.kr328.clash.core.Clash
import com.github.kr328.clash.core.model.*
import com.github.kr328.clash.service.StatusProvider
import com.github.kr328.clash.service.store.ServiceStore

object ProxyModePreferences {
    fun choice(config:ConfigurationOverride):String = when(config.routingPreset){
        "roylyl"->"rule";"music"->"music";"ai"->"ai"
        else->when(config.mode){TunnelState.Mode.Rule->"rule";TunnelState.Mode.Global->"global";TunnelState.Mode.Direct->"direct";else->"default"}
    }
    internal val choices = setOf("default", "rule", "music", "ai", "global", "direct")

    fun save(c: Context, config: ConfigurationOverride) = save(c, choice(config))

    /** Publish the mode only after the running core accepted the full preset. */
    @Synchronized
    internal fun commit(context: Context, config: ConfigurationOverride) {
        if (!StatusProvider.serviceRunning) {
            save(context, config)
            return
        }
        val id = ServiceStore(context).activeProfile ?: error("请先选择代理配置")
        check(StatusProvider.currentProfile != null) { "代理配置正在加载，请稍后重试" }
        val directory = context.importedDir.resolve(id.toString())
        if (config.routingPreset == "ai" || config.routingPreset == "roylyl") {
            BundledRoutingRules.install(context, directory)
        }
        check(Clash.applySessionRouting(directory, config)) { "无法切换分流模式，已保留当前配置" }
        save(context, config)
        // Update the UI, notification and widgets without requesting a profile reload.
        context.sendProfileLoaded(id)
    }

    fun save(c: Context, choice: String) {
        require(choice in choices)
        c.getSharedPreferences("proxy_mode", Context.MODE_PRIVATE).edit().putString("choice", choice).apply()
    }
    fun read(c:Context)=c.getSharedPreferences("proxy_mode",Context.MODE_PRIVATE).getString("choice","default").orEmpty()
    fun apply(context: Context, config: ConfigurationOverride, choice: String) {
        val preset = when (choice) {
            "rule" -> "roylyl"
            "music", "ai" -> choice
            else -> null
        }
        if (preset != null) RoutingPresets.apply(context, config, preset) else RoutingPresets.clear(config)
        config.mode = when (choice) {
            "rule", "music", "ai" -> TunnelState.Mode.Rule
            "global" -> TunnelState.Mode.Global
            "direct" -> TunnelState.Mode.Direct
            else -> null
        }
    }
}
