package com.github.kr328.clash.core.model

import org.junit.Assert.*
import org.junit.Test
import java.net.URLEncoder
import java.util.Base64

class SubscriptionInputTest {
    private val signed = "https://service.example.test/feed?token=a+b%2Fc&format=auto"
    private fun encoded(text: String) = URLEncoder.encode(text, "UTF-8")
    private fun base64(text: String) = Base64.getUrlEncoder().withoutPadding().encodeToString(text.toByteArray())

    @Test fun signedLinksAndWrappers() {
        val links = listOf(signed, encoded(signed), "clash://install-config?url=$signed&name=测试",
            "clashmeta://install-config?name=测试&url=" + encoded(signed),
            "sing-box://import-remote-profile?url=" + encoded(signed),
            "hiddify://import/$signed", "v2raytun://import/" + encoded(signed),
            "sub://" + base64(signed), "shadowrocket://add/" + base64(signed), base64(signed),
            "ssconf://" + signed.removePrefix("https://"))
        links.forEach { assertEquals(signed, SubscriptionInput.singleURL(it)) }
        assertEquals("测试", SubscriptionInput.parse(links[2]).single().name)
        assertEquals("站点", SubscriptionInput.parse(signed + "#%E7%AB%99%E7%82%B9").single().name)
        assertFalse(SubscriptionInput.parse(signed).single().toString().contains("token"))
    }

    @Test fun batchRetainsOrderDeduplicatesAndRejectsMixedSources() {
        val other = "http://second.example.test/sub"
        val sources = SubscriptionInput.parse("# 备注\n$signed\n$other\nclash://install-config?url=" + encoded(signed))
        assertEquals(listOf(signed, other), sources.map { it.url })
        assertNull(SubscriptionInput.singleURL("$other\n$signed"))
        assertThrows(IllegalArgumentException::class.java) { SubscriptionInput.parse("$signed\nss://example") }
        assertThrows(IllegalArgumentException::class.java) {
            SubscriptionInput.parse((1..21).joinToString("\n") { "$other/$it" })
        }
    }

    @Test fun preserveNestedSigningParametersAndPercentLabels() {
        for (suffix in listOf("&type=clash", "&update-interval=77", "&update-interval=77&type=yaml")) {
            val nested = signed + suffix
            val (item, minutes) = SubscriptionInput.external("clash://install-config?url=$nested#剩余50%")
            assertEquals(nested, item.url)
            assertEquals("剩余50%", item.name)
            assertEquals(0L, minutes)
            val encodedLink = "clash://install-config?url=" + encoded(nested) + "&update-interval=60#%E5%89%A9%E4%BD%9950%"
            val (wrapped, interval) = SubscriptionInput.external(encodedLink)
            assertEquals(nested, wrapped.url)
            assertEquals(60L, interval)
            assertEquals("剩余50%", wrapped.name)
        }
        assertThrows(IllegalArgumentException::class.java) { SubscriptionInput.external("content://not-a-subscription") }
        assertThrows(IllegalArgumentException::class.java) { SubscriptionInput.external("sub://" + base64("ss://example")) }
        assertThrows(IllegalArgumentException::class.java) { SubscriptionInput.external("clash://install-config?url=file%3A%2F%2Fexample") }
        assertThrows(IllegalArgumentException::class.java) { SubscriptionInput.external("hiddify://import/http://user:pass@host.example.test:8080") }
    }

    @Test fun inlineNodesAndConfigNeverBecomeSubscriptions() {
        val nodes = "ss://example#标签\ntrojan://sample@node.example.test:443"
        val proxy = "http://user:password@node.example.test:8080"
        for (text in listOf(nodes, base64(nodes), "shadowrocket://add/" + base64(nodes))) {
            val local = SubscriptionInput.parse(text).single()
            assertNull(local.url)
            assertEquals(nodes, local.content)
        }
        assertEquals(proxy, SubscriptionInput.parse(proxy).single().content)
        val yaml = "# 说明\nproxies:\n  - name: example\n    type: direct"
        assertEquals(yaml, SubscriptionInput.parse(yaml).single().content)
    }

    @Test fun invalidRemoteInputDoesNotLeak() {
        for (source in listOf("https://user:secret@host.example.test/path", "https://host.example.test:70000",
            "clash://install-config?url=not-a-link", "clash://install-config?url=%zz", "sub://invalid")) {
            val error = assertThrows(IllegalArgumentException::class.java) { SubscriptionInput.parse(source) }
            assertFalse(error.toString().contains("secret"))
            assertFalse(error.toString().contains("host.example.test"))
        }
    }
}
