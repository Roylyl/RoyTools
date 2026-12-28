package com.github.kr328.clash.core.model

import java.net.URI
import java.net.URLDecoder
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/** Only explicit user input can become a remote subscription. Server responses go straight to the core. */
object SubscriptionInput {
    // Intentionally not a data class: toString must not print credentials or a signed subscription URL.
    class Source internal constructor(val url: String?, val name: String, val content: String? = null)

    private const val LIMIT = 12 * 1024 * 1024
    private val web = Regex("^https?://", RegexOption.IGNORE_CASE)
    private val scheme = Regex("^[a-z][a-z0-9+.-]*(?:://|%3a%2f%2f)", RegexOption.IGNORE_CASE)
    private val wrappers = setOf("clash", "clashmeta", "clash-verge", "clash-verge-rev", "clashmi", "mihomo",
        "flclash", "stash", "sing-box", "v2rayng", "v2rayn", "hiddify", "v2raytun", "surge",
        "shadowrocket", "sub", "ssconf")
    private val verbs = setOf("install-config", "install-sub", "import-remote-profile", "import",
        "add-subscription", "addprofile")
    private val target = Regex("(?:^|&)(?:url|config|link)=([^&]+)", RegexOption.IGNORE_CASE)
    private val label = Regex("(?:^|&)name=([^&]+)", RegexOption.IGNORE_CASE)

    private fun invalid(): Nothing = throw IllegalArgumentException("无法识别订阅地址，请检查链接是否完整")

    // URLDecoder normally treats '+' as a space. Signed query strings must retain it verbatim.
    private fun decode(value: String): String = try {
        URLDecoder.decode(value.replace("+", "%2B"), "UTF-8")
    } catch (_: IllegalArgumentException) { invalid() }

    @OptIn(ExperimentalEncodingApi::class)
    private fun unpack(value: String): String? {
        val raw = value.filterNot(Char::isWhitespace)
        if (raw.length % 4 == 1 || !raw.all { it.isLetterOrDigit() || it in "+/-_=" }) return null
        return try {
            val padded = raw.replace('-', '+').replace('_', '/').padEnd((raw.length + 3) / 4 * 4, '=')
            Base64.decode(padded).decodeToString().trim()
                .takeIf { scheme.containsMatchIn(it) }
        } catch (_: IllegalArgumentException) { null }
    }

    private fun title(value: String): String = value.filterNot(Char::isISOControl).trim().take(100)
        .takeUnless { "://" in it || "?token=" in it } ?: ""

    private fun fragment(value: String): String = title(decode(value.replace(Regex("%(?![a-fA-F0-9]{2})"), "%25")))

    private fun source(raw: String, depth: Int = 0, name: String = ""): Source {
        if (depth > 3) invalid()
        val input = raw.trim().removeSurrounding("<", ">")
        val text = if (!input.contains("://") && scheme.containsMatchIn(input)) decode(input) else input
        val base = text.substringBefore('#')
        val hint = name.ifBlank { fragment(text.substringAfter('#', "")) }
        if (web.containsMatchIn(base)) {
            val url = base.replace("&amp;", "&", ignoreCase = true)
            val uri = try { URI(url) } catch (_: Exception) { invalid() }
            if (uri.host.isNullOrBlank() || uri.port !in -1..65535 || uri.port == 0) invalid()
            if (uri.rawUserInfo != null) {
                // An authenticated HTTP proxy is a node. Never fetch it as a subscription.
                if (uri.port <= 0 || uri.rawPath !in listOf("", "/")) invalid()
                return Source(null, "本地节点", text)
            }
            val tag = hint.ifBlank { label.find(uri.rawQuery.orEmpty())?.let { fragment(it.groupValues[1]) }.orEmpty() }
            return Source(uri.scheme.lowercase() + url.substring(uri.scheme.length), tag.ifBlank { uri.host })
        }
        val kind = base.substringBefore("://").lowercase()
        if (kind !in wrappers) return Source(null, "本地节点", text)
        val payload = base.substringAfter("://")
        if (kind == "ssconf") return source("https://" + payload, depth + 1, hint)
        if (kind == "sub" || kind == "shadowrocket" && payload.startsWith("add/", true)) {
            val inner = if (kind == "sub") payload else payload.drop(4)
            val link = if (scheme.containsMatchIn(inner)) inner else unpack(decode(inner.substringBefore('?'))) ?: invalid()
            return source(link, depth + 1, hint)
        }
        if (kind in setOf("hiddify", "v2raytun") && payload.startsWith("import/", true))
            return source(payload.drop(7), depth + 1, hint)
        if (payload.substringBefore('?').trim('/').lowercase() !in verbs) invalid()
        val query = payload.substringAfter('?', "").replace("&amp;", "&", ignoreCase = true)
        val match = target.find(query)?.groups?.get(1) ?: invalid()
        // Some clients omit percent encoding. Preserve the nested URL's token and remaining parameters.
        val nested = if (web.containsMatchIn(match.value)) {
            query.substring(match.range.first).replace(Regex("(?i)&name=[^&]*$"), "")
        } else decode(match.value)
        if (!scheme.containsMatchIn(nested)) invalid()
        val tag = hint.ifBlank { label.find(query)?.let { fragment(it.groupValues[1]) }.orEmpty() }
        return source(nested, depth + 1, tag)
    }

    fun parse(input: String): List<Source> {
        require(input.length <= LIMIT && input.toByteArray().size <= LIMIT) { "配置不能超过12MB" }
        val text = input.trim().removePrefix("\uFEFF").trimStart()
        if (text.isEmpty()) invalid()
        val first = text.lineSequence().map(String::trim)
            .firstOrNull { it.isNotBlank() && !it.startsWith('#') && !it.startsWith("//") } ?: invalid()
        val value = if (scheme.containsMatchIn(first.removePrefix("<"))) text
            else unpack(text) ?: return listOf(Source(null, "本地配置", text))
        val links = linkedMapOf<String, Source>()
        val nodes = mutableListOf<String>()
        value.lineSequence().map(String::trim).filter { it.isNotEmpty() && !it.startsWith('#') && !it.startsWith("//") }
            .forEach { line ->
                val item = source(line)
                if (item.url != null) links[item.url] = item else nodes.add(requireNotNull(item.content))
                require(links.size <= 20) { "每次最多添加20个订阅地址" }
            }
        require(nodes.isEmpty() || links.isEmpty()) { "请将订阅链接和本地节点分开导入" }
        if (links.isNotEmpty()) return links.values.toList()
        if (nodes.isEmpty()) invalid()
        return listOf(Source(null, "本地节点", nodes.joinToString("\n")))
    }

    fun singleURL(value: String): String? = runCatching { parse(value).singleOrNull()?.url }.getOrNull()

    // Treat parameters after a literal nested URL as part of that URL, not as scheduling instructions.
    fun external(value: String): Pair<Source, Long> {
        if (value.substringBefore("://").lowercase() !in wrappers) invalid()
        val item = parse(value).singleOrNull()?.takeIf { it.url != null } ?: invalid()
        val query = value.substringBefore('#').substringAfter('?', "")
        val link = target.find(query)?.groups?.get(1)
        val metadata = when {
            link == null -> ""
            web.containsMatchIn(link.value) -> query.substring(0, link.range.first)
            else -> query
        }
        val minutes = Regex("(?i)(?:^|&)update-interval=(\\d+)(?:&|$)").find(metadata)
            ?.groupValues?.get(1)?.toLongOrNull() ?: 0L
        return item to minutes
    }
}
