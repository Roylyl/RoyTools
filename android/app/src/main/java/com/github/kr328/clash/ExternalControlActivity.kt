package com.github.kr328.clash

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import com.github.kr328.clash.common.constants.Intents
import com.github.kr328.clash.common.util.intent
import com.github.kr328.clash.common.util.setUUID
import com.github.kr328.clash.core.model.SubscriptionInput
import com.github.kr328.clash.remote.StatusClient
import com.github.kr328.clash.service.StatusProvider
import com.github.kr328.clash.service.model.Profile
import com.github.kr328.clash.util.startClashService
import com.github.kr328.clash.util.stopClashService
import com.github.kr328.clash.util.withProfile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit
import com.github.kr328.clash.design.R

class ExternalControlActivity : Activity(), CoroutineScope by MainScope() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)

        when(intent.action) {
            Intent.ACTION_VIEW -> {
                val uri = intent.data ?: return finish()
                launch {
                    try {
                        val (item, minutes) = withContext(Dispatchers.Default) {
                            SubscriptionInput.external(uri.toString())
                        }
                        val address = requireNotNull(item.url)
                        val interval = if (minutes > 0)
                            TimeUnit.MINUTES.toMillis(minutes.coerceAtLeast(15L)) else 0L
                        val uuid = withProfile {
                            val draft = create(Profile.Type.Url, item.name, address)
                            try {
                                if (interval > 0) patch(draft, item.name, address, interval, null)
                                draft
                            } catch (e: Exception) {
                                runCatching { release(draft) }
                                throw e
                            }
                        }
                        // An external intent may prepare a draft, never activate or fetch it without confirmation.
                        startActivity(PropertiesActivity::class.intent.setUUID(uuid))
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        Toast.makeText(this@ExternalControlActivity, R.string.proxy_profiles_import_error, Toast.LENGTH_LONG).show()
                    } finally {
                        finish()
                    }
                }
                return
            }

            Intents.ACTION_TOGGLE_CLASH -> {
                if (isClashRunning()) {
                    stopClash()
                } else {
                    startClash()
                }
            }
            
            Intents.ACTION_START_CLASH -> {
                if (isClashRunning()) {
                    Toast.makeText(this, R.string.external_control_started, Toast.LENGTH_LONG).show()
                } else {
                    startClash()
                }
            }
            
            Intents.ACTION_STOP_CLASH -> {
                stopClash()
            }
        }
        return finish()
    }

    private fun isClashRunning(): Boolean {
        // A newer explicit Start may supersede a Stop whose runtime cleanup is pending.
        return StatusProvider.shouldStartClashOnBoot && StatusClient(this).currentProfile() != null
    }

    private fun startClash() {
//        if (currentProfile == null) {
//            Toast.makeText(this, R.string.no_profile_selected, Toast.LENGTH_LONG).show()
//            return
//        }
        val vpnRequest = startClashService()
        if (vpnRequest != null) {
            Toast.makeText(this, R.string.unable_to_start_vpn, Toast.LENGTH_LONG).show()
            return
        }
        Toast.makeText(this, R.string.external_control_started, Toast.LENGTH_LONG).show()
    }

    private fun stopClash() {
        stopClashService()
        Toast.makeText(this, R.string.external_control_stopped, Toast.LENGTH_LONG).show()
    }

    override fun finish() {
        super.finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }
}
