// SPDX-License-Identifier: GPL-3.0-only
package subscription

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

// convertJSON consumes the already decoded subscription. Keep native Clash
// documents intact, including their routing policy and provider definitions.
func convertJSON(doc any) (nodes []any, format string, skipped int, matched bool) {
	root, _ := doc.(map[string]any)
	for _, key := range []string{"proxies", "proxy-providers", "proxy-groups", "rules"} {
		if _, exists := root[key]; exists {
			return nil, "", 0, false
		}
	}
	entries, sing := root["outbounds"].([]any)
	if !sing {
		entries, _ = doc.([]any)
		if entries == nil {
			entries, _ = root["servers"].([]any)
		}
	}
	for _, entry := range entries {
		item, _ := entry.(map[string]any)
		_, hasType := item["type"].(string)
		_, hasMethod := item["method"]
		_, hasPort := item["server_port"]
		if (sing && hasType) || (!sing && hasMethod && hasPort) {
			matched = true
			break
		}
	}
	if !matched {
		return nil, "", 0, false
	}
	format = "SIP008"
	if sing {
		format = "sing-box"
	}
	for _, entry := range entries {
		item, _ := entry.(map[string]any)
		if sing {
			switch item["type"] {
			case "selector", "urltest", "direct", "block", "dns":
				continue
			}
		}
		var decoder outboundDecoder
		node := decoder.node(item, !sing)
		if decoder.invalid || !validNode(node) {
			skipped++
			continue
		}
		nodes = append(nodes, node)
		if len(nodes) > MaxNodes {
			break // fromNodes handles the shared size limit and name collisions.
		}
	}
	return nodes, format, skipped, true
}

// A decoder belongs to one node. Invalid or unrepresentable options reject
// that entire node; no partial credentials or relaxed TLS policy are emitted.
type outboundDecoder struct {
	invalid bool
}

func (d *outboundDecoder) require(ok bool) {
	if !ok {
		d.invalid = true
	}
}

func outboundPresent(v any) bool {
	switch value := v.(type) {
	case nil:
		return false
	case bool:
		return value
	case string:
		return value != ""
	case []any:
		return len(value) != 0
	}
	return true
}

func (d *outboundDecoder) object(v any, allowed string) map[string]any {
	obj, ok := v.(map[string]any)
	d.require(ok)
	if allowed != "" {
		keys := " " + allowed + " "
		for k, value := range obj {
			if outboundPresent(value) && (strings.Contains(k, " ") || !strings.Contains(keys, " "+k+" ")) {
				d.invalid = true
				break
			}
		}
	}
	return obj
}

func (d *outboundDecoder) text(v any) string {
	s, ok := v.(string)
	d.require(ok && s != "" && !strings.ContainsAny(s, "\r\n\x00"))
	return s
}

func (d *outboundDecoder) optional(v any, fallback string) string {
	if v == nil || v == "" {
		return fallback
	}
	return d.text(v)
}

func (d *outboundDecoder) number(v any, fallback, min, max int) int {
	if v == nil {
		d.require(fallback >= min && fallback <= max)
		return fallback
	}
	var n int64
	switch value := v.(type) {
	case int:
		n = int64(value)
	case int64:
		n = value
	case uint64:
		d.require(value <= uint64(max))
		n = int64(value)
	case float64:
		n = int64(value)
		d.require(float64(n) == value)
	case string:
		parsed, err := strconv.ParseUint(value, 10, 31)
		d.require(err == nil)
		n = int64(parsed)
	default:
		d.invalid = true
	}
	d.require(n >= int64(min) && n <= int64(max))
	return int(n)
}

func (d *outboundDecoder) flag(v any, fallback bool) bool {
	if v == nil {
		return fallback
	}
	value, ok := v.(bool)
	d.require(ok)
	return value
}

func (d *outboundDecoder) list(v any) []string {
	items, many := v.([]any)
	if !many {
		return []string{d.text(v)}
	}
	values := make([]string, 0, len(items))
	for _, item := range items {
		values = append(values, d.text(item))
	}
	return values
}

var (
	outboundHeader    = regexp.MustCompile("^[A-Za-z0-9!#$%&'*+.^_|~-]+$")
	outboundPublicKey = regexp.MustCompile("^[A-Za-z0-9_-]{43}$")
	outboundShortID   = regexp.MustCompile("^([A-Fa-f0-9]{2}){0,8}$")
	outboundDuration  = regexp.MustCompile("^([0-9]+)([smh])$")
)

func (d *outboundDecoder) headers(v any) map[string]string {
	headers := make(map[string]string)
	if v == nil {
		return headers
	}
	for key, raw := range d.object(v, "") {
		values := d.list(raw)
		if !outboundHeader.MatchString(key) || len(values) != 1 {
			d.invalid = true
			continue
		}
		headers[key] = values[0]
	}
	return headers
}

func (d *outboundDecoder) tls(p map[string]any, raw any) {
	if raw == nil {
		return
	}
	t := d.object(raw, "enabled server_name insecure alpn disable_sni utls reality ech")
	v2 := p["type"] == "vless" || p["type"] == "vmess"
	optional := v2 || p["type"] == "http"
	intrinsic := p["type"] == "trojan" || p["type"] == "anytls" || p["type"] == "tuic" || p["type"] == "hysteria2"
	if !d.flag(t["enabled"], intrinsic) {
		d.require(!intrinsic)
		d.object(t, "enabled")
		return
	}
	d.require(optional || intrinsic)
	if optional {
		p["tls"] = true
	}
	if outboundPresent(t["server_name"]) {
		key := "sni"
		if v2 {
			key = "servername"
		}
		p[key] = d.text(t["server_name"])
	}
	p["skip-cert-verify"] = d.flag(t["insecure"], false)
	if outboundPresent(t["alpn"]) {
		d.require(p["type"] != "http")
		p["alpn"] = d.list(t["alpn"])
	}
	if d.flag(t["disable_sni"], false) {
		d.require(p["type"] == "tuic")
		p["disable-sni"] = true
	}
	if outboundPresent(t["ech"]) {
		ech := d.object(t["ech"], "")
		d.require(ech["enabled"] == false)
	}
	if outboundPresent(t["utls"]) {
		u := d.object(t["utls"], "enabled fingerprint")
		if d.flag(u["enabled"], false) {
			d.require(v2 || p["type"] == "trojan" || p["type"] == "anytls")
			p["client-fingerprint"] = d.optional(u["fingerprint"], "chrome")
		}
	}
	if outboundPresent(t["reality"]) {
		reality := d.object(t["reality"], "enabled public_key short_id")
		if d.flag(reality["enabled"], false) {
			pub := d.text(reality["public_key"])
			short := d.optional(reality["short_id"], "")
			d.require((v2 || p["type"] == "trojan") && outboundPublicKey.MatchString(pub) && outboundShortID.MatchString(short))
			p["reality-opts"] = map[string]any{"public-key": pub, "short-id": short}
			if p["client-fingerprint"] == nil {
				p["client-fingerprint"] = "chrome"
			}
		} else {
			d.require(!outboundPresent(reality["public_key"]) && !outboundPresent(reality["short_id"]))
		}
	}
}

func (d *outboundDecoder) transport(p map[string]any, raw any) {
	if raw == nil {
		return
	}
	d.require(p["type"] == "vmess" || p["type"] == "vless" || p["type"] == "trojan")
	t := d.object(raw, "")
	alpn, _ := p["alpn"].([]string)
	switch t["type"] {
	case "grpc":
		d.object(t, "type service_name")
		for _, protocol := range alpn {
			d.require(protocol == "h2")
		}
		p["network"] = "grpc"
		p["grpc-opts"] = map[string]any{"grpc-service-name": d.optional(t["service_name"], "")}
	case "ws", "httpupgrade":
		d.object(t, "type path headers host max_early_data early_data_header_name")
		d.require(p["reality-opts"] == nil)
		for _, protocol := range alpn {
			d.require(protocol == "http/1.1")
		}
		headers := d.headers(t["headers"])
		if outboundPresent(t["host"]) {
			for key := range headers {
				d.require(!strings.EqualFold(key, "host"))
			}
			headers["Host"] = d.text(t["host"])
		}
		opts := map[string]any{"path": d.optional(t["path"], "/"), "headers": headers}
		if t["type"] == "httpupgrade" {
			opts["v2ray-http-upgrade"] = true
		}
		if t["max_early_data"] != nil {
			opts["max-early-data"] = d.number(t["max_early_data"], 0, 0, 2147483647)
		}
		if outboundPresent(t["early_data_header_name"]) {
			opts["early-data-header-name"] = d.text(t["early_data_header_name"])
		}
		p["network"], p["ws-opts"] = "ws", opts
	case "http":
		d.require(p["tls"] == true && p["type"] != "trojan")
		d.object(t, "type host path")
		host := t["host"]
		if !outboundPresent(host) {
			host = p["servername"]
			if host == nil {
				host = p["server"]
			}
		}
		p["network"] = "h2"
		p["h2-opts"] = map[string]any{"path": d.optional(t["path"], "/"), "host": d.list(host)}
	default:
		d.invalid = true
	}
}

func (d *outboundDecoder) plugin(p, s map[string]any) {
	if !outboundPresent(s["plugin"]) && !outboundPresent(s["plugin_opts"]) {
		return
	}
	raw := make(map[string]any)
	for _, part := range strings.Split(d.text(s["plugin_opts"]), ";") {
		if part == "" {
			continue
		}
		key, value, assigned := strings.Cut(part, "=")
		d.require(raw[key] == nil)
		if assigned {
			raw[key] = d.text(value)
		} else {
			raw[key] = true
		}
	}
	opts := make(map[string]any)
	switch s["plugin"] {
	case "obfs-local", "simple-obfs", "obfs":
		d.object(raw, "obfs obfs-host")
		d.require(raw["obfs"] == "http" || raw["obfs"] == "tls")
		p["plugin"] = "obfs"
		opts["mode"] = raw["obfs"]
		if raw["obfs-host"] != nil {
			opts["host"] = d.text(raw["obfs-host"])
		}
	case "v2ray-plugin":
		d.object(raw, "mode host path tls mux")
		d.require(raw["mode"] == nil || raw["mode"] == "websocket")
		p["plugin"] = "v2ray-plugin"
		opts["mode"] = "websocket"
		for _, key := range []string{"host", "path"} {
			if raw[key] != nil {
				opts[key] = d.text(raw[key])
			}
		}
		for _, key := range []string{"tls", "mux"} {
			switch raw[key] {
			case nil:
			case true, "true", "1":
				opts[key] = true
			case "false", "0":
				opts[key] = false
			default:
				d.invalid = true
			}
		}
	default:
		d.invalid = true
	}
	p["plugin-opts"] = opts
}

func (d *outboundDecoder) multiplex(p map[string]any, raw any) {
	if !outboundPresent(raw) {
		return
	}
	m := d.object(raw, "enabled protocol max_connections min_streams max_streams padding")
	if !d.flag(m["enabled"], false) {
		return
	}
	protocol := d.optional(m["protocol"], "h2mux")
	d.require(protocol == "smux" || protocol == "yamux" || protocol == "h2mux")
	opts := map[string]any{"enabled": true, "protocol": protocol, "padding": d.flag(m["padding"], false)}
	for _, key := range []string{"max_connections", "min_streams", "max_streams"} {
		if m[key] != nil {
			opts[strings.ReplaceAll(key, "_", "-")] = d.number(m[key], 0, 0, 2147483647)
		}
	}
	p["smux"] = opts
}

var outboundFields = map[string]string{
	"shadowsocks": "method password plugin plugin_opts udp_over_tcp",
	"vmess":       "uuid security alter_id global_padding authenticated_length packet_encoding",
	"vless":       "uuid flow packet_encoding",
	"trojan":      "password",
	"hysteria2":   "password obfs up_mbps down_mbps",
	"tuic":        "uuid password congestion_control udp_relay_mode zero_rtt_handshake",
	"anytls":      "password idle_session_check_interval idle_session_timeout min_idle_session",
	"socks":       "version username password",
	"http":        "username password headers",
}

func (d *outboundDecoder) node(s map[string]any, sip bool) map[string]any {
	kind, _ := s["type"].(string)
	if sip {
		d.require(s["type"] == nil || s["type"] == "" || s["type"] == "ss" || s["type"] == "shadowsocks")
		kind = "shadowsocks"
	}
	fields, known := outboundFields[kind]
	if !known {
		d.invalid = true
		return nil
	}
	d.object(s, "type tag name remarks id group server server_port tls transport network tcp_fast_open tcp_multi_path multiplex "+fields)
	server := d.text(s["server"])
	if strings.HasPrefix(server, "[") && strings.HasSuffix(server, "]") {
		server = server[1 : len(server)-1]
	}
	d.require(strings.IndexFunc(server, unicode.IsSpace) < 0 && !strings.ContainsAny(server, "/@?#\\[]"))
	port := d.number(s["server_port"], 0, 1, 65535)
	name := server + ":" + strconv.Itoa(port)
	for _, key := range []string{"tag", "remarks", "name"} {
		if outboundPresent(s[key]) {
			name = strings.TrimSpace(d.text(s[key]))
			break
		}
	}
	d.require(name != "")
	p := map[string]any{"name": name, "server": server, "port": port, "type": kind}
	if kind == "shadowsocks" {
		p["type"] = "ss"
	} else if kind == "socks" {
		p["type"] = "socks5"
	}
	tcp, udp := true, true
	if s["network"] != nil {
		tcp, udp = false, false
		for _, network := range d.list(s["network"]) {
			switch network {
			case "tcp":
				tcp = true
			case "udp":
				udp = true
			default:
				d.invalid = true
			}
		}
	}
	d.require(tcp)
	if kind == "hysteria2" || kind == "tuic" {
		d.require(udp)
	} else if kind != "http" {
		p["udp"] = udp
	}
	if d.flag(s["tcp_fast_open"], false) {
		p["tfo"] = true
	}
	if d.flag(s["tcp_multi_path"], false) {
		p["mptcp"] = true
	}
	d.multiplex(p, s["multiplex"])
	d.tls(p, s["tls"])
	d.transport(p, s["transport"])
	if kind == "vmess" || kind == "vless" || kind == "tuic" {
		p["uuid"] = d.text(s["uuid"])
	}
	switch kind {
	case "shadowsocks", "trojan", "hysteria2", "tuic", "anytls":
		p["password"] = d.text(s["password"])
	}
	if outboundPresent(s["packet_encoding"]) {
		d.require(s["packet_encoding"] == "xudp" || s["packet_encoding"] == "packetaddr")
		p["packet-encoding"] = s["packet_encoding"]
	}
	switch kind {
	case "shadowsocks":
		p["cipher"] = d.text(s["method"])
		d.plugin(p, s)
		if outboundPresent(s["udp_over_tcp"]) {
			uot := map[string]any{"enabled": true}
			if s["udp_over_tcp"] != true {
				uot = d.object(s["udp_over_tcp"], "enabled version")
			}
			if d.flag(uot["enabled"], false) {
				p["udp-over-tcp"] = true
				p["udp-over-tcp-version"] = d.number(uot["version"], 2, 1, 2)
			}
		}
	case "vmess":
		p["alterId"] = d.number(s["alter_id"], 0, 0, 2147483647)
		p["cipher"] = d.optional(s["security"], "auto")
		for _, key := range []string{"global_padding", "authenticated_length"} {
			if d.flag(s[key], false) {
				p[strings.ReplaceAll(key, "_", "-")] = true
			}
		}
	case "vless":
		if outboundPresent(s["flow"]) {
			d.require(s["flow"] == "xtls-rprx-vision" && p["tls"] == true)
			p["flow"] = s["flow"]
		}
	case "hysteria2":
		if outboundPresent(s["obfs"]) {
			obfs := d.object(s["obfs"], "type password")
			d.require(obfs["type"] == "salamander")
			p["obfs"] = obfs["type"]
			p["obfs-password"] = d.text(obfs["password"])
		}
		for _, key := range []string{"up", "down"} {
			if v := s[key+"_mbps"]; v != nil {
				speed := d.number(v, 0, 0, 2147483647)
				if speed > 0 {
					p[key] = strconv.Itoa(speed) + " Mbps"
				}
			}
		}
	case "tuic":
		if outboundPresent(s["congestion_control"]) {
			p["congestion-controller"] = d.text(s["congestion_control"])
		}
		if outboundPresent(s["udp_relay_mode"]) {
			d.require(s["udp_relay_mode"] == "native" || s["udp_relay_mode"] == "quic")
			p["udp-relay-mode"] = s["udp_relay_mode"]
		}
		if d.flag(s["zero_rtt_handshake"], false) {
			p["reduce-rtt"] = true
		}
	case "anytls":
		for _, key := range []string{"idle_session_check_interval", "idle_session_timeout"} {
			if !outboundPresent(s[key]) {
				continue
			}
			parts := outboundDuration.FindStringSubmatch(d.text(s[key]))
			if parts == nil {
				d.invalid = true
				continue
			}
			scale := map[string]int{"s": 1, "m": 60, "h": 3600}[parts[2]]
			p[strings.ReplaceAll(key, "_", "-")] = d.number(parts[1], 0, 0, 2147483647/scale) * scale
		}
		if s["min_idle_session"] != nil {
			p["min-idle-session"] = d.number(s["min_idle_session"], 0, 0, 2147483647)
		}
	case "socks", "http":
		if kind == "socks" {
			d.number(s["version"], 5, 5, 5)
		}
		if outboundPresent(s["headers"]) {
			p["headers"] = d.headers(s["headers"])
		}
		for _, key := range []string{"username", "password"} {
			if outboundPresent(s[key]) {
				p[key] = d.text(s[key])
			}
		}
	}
	return p
}
