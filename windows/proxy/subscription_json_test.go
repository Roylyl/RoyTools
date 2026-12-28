// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// All inputs use synthetic endpoints and exercise the same normalization RPC
// payload as the Windows application. No proxy adapter or service is started.
type subscriptionObject = map[string]any

func jsonOutbound(fields ...subscriptionObject) subscriptionObject {
	node := subscriptionObject{"server": "node.example.test", "server_port": 443}
	for _, group := range fields {
		for key, value := range group {
			node[key] = value
		}
	}
	return node
}

func normalizeJSONFixture(t *testing.T, input any) (*normalizedSubscription, error) {
	t.Helper()
	body, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal("\ufeff" + string(body))
	if err != nil {
		t.Fatal(err)
	}
	return normalizeSubscription(raw)
}

func requireJSONNodes(t *testing.T, input any, format string, count, skipped int) []subscriptionObject {
	t.Helper()
	result, err := normalizeJSONFixture(t, input)
	if err != nil {
		t.Fatal(err)
	}
	if result.Format != format || result.NodeCount != count || result.Skipped != skipped {
		t.Fatalf("got %q, %d nodes and %d skipped; want %q, %d and %d", result.Format, result.NodeCount, result.Skipped, format, count, skipped)
	}
	var doc struct {
		Proxies []subscriptionObject `yaml:"proxies"`
	}
	if err := yaml.Unmarshal([]byte(result.Body), &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Proxies) != count {
		t.Fatalf("decoded %d nodes, want %d", len(doc.Proxies), count)
	}
	return doc.Proxies
}

func requireJSONFields(t *testing.T, node, want subscriptionObject) {
	t.Helper()
	for key, value := range want {
		if !reflect.DeepEqual(node[key], value) {
			t.Errorf("incorrect %s field: got %#v, want %#v", key, node[key], value)
		}
	}
}

func TestSubscriptionJSONDispatch(t *testing.T) {
	for _, input := range []string{
		"proxies: []", "ss://test@example.test:1\nvless://test@example.test:2",
		`{"proxies":[],"outbounds":[{"type":"direct"}]}`, `{"outbounds":[{"protocol":"vmess"}]}`,
		`[{"name":"普通数组"}]`, `{"servers":["example.test"]}`, "{invalid", "", "null",
	} {
		raw, _ := json.Marshal(input)
		result, err := normalizeSubscription(raw)
		if err == nil && (result.Format == "sing-box" || result.Format == "SIP008") {
			t.Errorf("unrelated input classified as %s: %q", result.Format, input)
		}
	}
	native := `{"mode":"direct","proxies":[{"name":"local","type":"http","server":"node.example.test","port":80}],"outbounds":[{"type":"direct"}]}`
	raw, _ := json.Marshal(native)
	result, err := normalizeSubscription(raw)
	if err != nil || result.Format != "Clash JSON" || result.Body != native {
		t.Fatalf("native Clash JSON must take precedence: %v", err)
	}
}

func TestSubscriptionJSONSIP008(t *testing.T) {
	ss := subscriptionObject{"method": "aes-256-gcm", "password": "test-only", "remarks": "测试"}
	servers := []any{
		jsonOutbound(ss, subscriptionObject{"plugin": "obfs-local", "plugin_opts": "obfs=tls;obfs-host=front.example.test"}),
		jsonOutbound(ss, subscriptionObject{"server": "[2001:db8::1]", "server_port": "9443", "plugin": "v2ray-plugin", "plugin_opts": "tls;host=cdn.example.test;path=/ws;mode=websocket;mux=0"}),
		jsonOutbound(ss, subscriptionObject{"remarks": "DIRECT"}),
		jsonOutbound(ss, subscriptionObject{"plugin": "unknown-plugin"}),
		jsonOutbound(ss, subscriptionObject{"server_port": 0}),
		jsonOutbound(ss, subscriptionObject{"password": ""}),
	}
	nodes := requireJSONNodes(t, subscriptionObject{"version": 1, "servers": servers}, "SIP008", 3, 3)
	if !reflect.DeepEqual(nodes, requireJSONNodes(t, servers, "SIP008", 3, 3)) {
		t.Fatal("SIP008 object and array yielded different proxies")
	}
	want := subscriptionObject{"name": "测试", "type": "ss", "server": "node.example.test", "port": 443, "cipher": "aes-256-gcm",
		"password": "test-only", "udp": true, "plugin": "obfs", "plugin-opts": subscriptionObject{"mode": "tls", "host": "front.example.test"}}
	if !reflect.DeepEqual(nodes[0], want) {
		t.Fatalf("unexpected Shadowsocks fields: %#v", nodes[0])
	}
	// Names go through the shared collision and reserved-name handling in fromNodes.
	requireJSONFields(t, nodes[1], subscriptionObject{"name": "测试-2", "server": "2001:db8::1", "port": 9443,
		"plugin": "v2ray-plugin", "plugin-opts": subscriptionObject{"mode": "websocket", "tls": true, "host": "cdn.example.test", "path": "/ws", "mux": false}})
	requireJSONFields(t, nodes[2], subscriptionObject{"name": "DIRECT节点"})
}

func TestSubscriptionJSONTransports(t *testing.T) {
	key := strings.Repeat("A", 43)
	tls := subscriptionObject{"enabled": true, "server_name": "tls.example.test", "insecure": false}
	outbounds := []any{
		subscriptionObject{"type": "selector"}, subscriptionObject{"type": "urltest"}, subscriptionObject{"type": "direct"},
		subscriptionObject{"type": "block"}, subscriptionObject{"type": "dns"},
		jsonOutbound(subscriptionObject{"type": "vless", "uuid": fixtureUUID, "tag": "线路一", "flow": "xtls-rprx-vision", "packet_encoding": "xudp",
			"tls": subscriptionObject{"enabled": true, "server_name": "tls.example.test", "insecure": false,
				"utls":    subscriptionObject{"enabled": true, "fingerprint": "firefox"},
				"reality": subscriptionObject{"enabled": true, "public_key": key, "short_id": "aabb"}}}),
		jsonOutbound(subscriptionObject{"type": "vmess", "uuid": fixtureUUID, "security": "auto", "alter_id": 0, "tls": tls, "network": "tcp",
			"transport": subscriptionObject{"type": "ws", "path": "/example", "headers": subscriptionObject{"Host": []string{"cdn.example.test"}},
				"max_early_data": 1024, "early_data_header_name": "Sec-WebSocket-Protocol"}}),
		jsonOutbound(subscriptionObject{"type": "trojan", "password": "fake",
			"tls":       subscriptionObject{"enabled": true, "server_name": "tls.example.test", "insecure": true, "alpn": []string{"h2"}},
			"transport": subscriptionObject{"type": "grpc", "service_name": "test"}}),
	}
	nodes := requireJSONNodes(t, subscriptionObject{"outbounds": outbounds}, "sing-box", 3, 0)
	requireJSONFields(t, nodes[0], subscriptionObject{"tls": true, "servername": tls["server_name"], "skip-cert-verify": false,
		"client-fingerprint": "firefox", "flow": "xtls-rprx-vision", "packet-encoding": "xudp", "reality-opts": subscriptionObject{"public-key": key, "short-id": "aabb"}})
	requireJSONFields(t, nodes[1], subscriptionObject{"network": "ws", "udp": false, "cipher": "auto", "ws-opts": subscriptionObject{
		"path": "/example", "headers": subscriptionObject{"Host": "cdn.example.test"}, "max-early-data": 1024, "early-data-header-name": "Sec-WebSocket-Protocol"}})
	requireJSONFields(t, nodes[2], subscriptionObject{"sni": tls["server_name"], "skip-cert-verify": true, "alpn": []any{"h2"},
		"network": "grpc", "grpc-opts": subscriptionObject{"grpc-service-name": "test"}})
}

func TestSubscriptionJSONOutbounds(t *testing.T) {
	tls := subscriptionObject{"enabled": true, "server_name": "tls.example.test", "insecure": false}
	outbounds := []any{
		jsonOutbound(subscriptionObject{"type": "shadowsocks", "method": "aes-256-gcm", "password": "test-only", "remarks": "测试", "udp_over_tcp": subscriptionObject{"enabled": true, "version": 2}}),
		jsonOutbound(subscriptionObject{"type": "hysteria2", "password": "fake", "tls": tls, "obfs": subscriptionObject{"type": "salamander", "password": "test-obfs"}, "up_mbps": 20}),
		jsonOutbound(subscriptionObject{"type": "tuic", "uuid": fixtureUUID, "password": "fake", "tls": tls, "udp_relay_mode": "quic", "zero_rtt_handshake": true}),
		jsonOutbound(subscriptionObject{"type": "anytls", "password": "fake", "tls": tls, "idle_session_timeout": "2m"}),
		jsonOutbound(subscriptionObject{"type": "http", "username": "test", "password": "fake", "tls": tls, "headers": subscriptionObject{"X-Test": "test"}}),
		jsonOutbound(subscriptionObject{"type": "socks", "version": "5", "username": "test", "password": "fake"}),
	}
	nodes := requireJSONNodes(t, subscriptionObject{"outbounds": outbounds}, "sing-box", 6, 0)
	for i, want := range []subscriptionObject{
		{"type": "ss", "udp-over-tcp": true, "udp-over-tcp-version": 2},
		{"type": "hysteria2", "obfs-password": "test-obfs", "up": "20 Mbps"},
		{"type": "tuic", "udp-relay-mode": "quic", "reduce-rtt": true},
		{"type": "anytls", "idle-session-timeout": 120},
		{"type": "http", "tls": true, "headers": subscriptionObject{"X-Test": "test"}},
		{"type": "socks5", "username": "test"},
	} {
		requireJSONFields(t, nodes[i], want)
	}
}

func TestSubscriptionJSONRejectsLossyOptions(t *testing.T) {
	vless := subscriptionObject{"type": "vless", "uuid": fixtureUUID, "tls": subscriptionObject{"enabled": true, "server_name": "tls.example.test", "insecure": false}}
	overrideTLS := func(extra subscriptionObject) subscriptionObject {
		tls := subscriptionObject{"enabled": true, "server_name": "tls.example.test", "insecure": false}
		for k, v := range extra {
			tls[k] = v
		}
		return jsonOutbound(vless, subscriptionObject{"tls": tls})
	}
	bad := []any{
		overrideTLS(subscriptionObject{"certificate_public_key_sha256": []string{"test-pin"}}),
		overrideTLS(subscriptionObject{"ech": subscriptionObject{"enabled": true}}),
		overrideTLS(subscriptionObject{"min_version": "1.3"}),
		overrideTLS(subscriptionObject{"insecure": "false"}),
		overrideTLS(subscriptionObject{"reality": subscriptionObject{"enabled": true, "public_key": "bad"}}),
		jsonOutbound(vless, subscriptionObject{"transport": subscriptionObject{"type": "quic"}}),
		jsonOutbound(vless, subscriptionObject{"transport": subscriptionObject{"type": "ws", "headers": subscriptionObject{"Host": "a\r\nX-Test: b"}}}),
		jsonOutbound(vless, subscriptionObject{"detour": "chain"}),
		jsonOutbound(subscriptionObject{"type": "socks", "version": "4a"}),
		jsonOutbound(subscriptionObject{"type": "trojan", "password": "hidden", "tls": subscriptionObject{"enabled": false}}),
		jsonOutbound(subscriptionObject{"type": "shadowsocks", "method": "aes-256-gcm", "password": "test-only", "plugin": "v2ray-plugin", "plugin_opts": "tls;cert=private"}),
		nil,
	}
	nodes := requireJSONNodes(t, subscriptionObject{"outbounds": append(bad, jsonOutbound(vless))}, "sing-box", 1, len(bad))
	requireJSONFields(t, nodes[0], subscriptionObject{"type": "vless", "tls": true, "skip-cert-verify": false})
	result, err := normalizeJSONFixture(t, subscriptionObject{"outbounds": bad})
	if err == nil || result != nil || err.Error() != "订阅中没有可用节点或有效分流规则" {
		t.Fatal("all-unsupported input must return a generic error without endpoint or credentials")
	}
}
