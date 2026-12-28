package main

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"

	"github.com/metacubex/mihomo/adapter"
	"gopkg.in/yaml.v3"
)

// Synthetic names only. No fixture is loaded with ParseRawConfig or started.
func normalizeFixture(text string) (*normalizedSubscription, error) {
	raw, _ := json.Marshal(text)
	v, err := (&engine{}).handle(message{Op: "normalize-subscription", Profile: raw})
	if err != nil {
		return nil, err
	}
	return v.(*normalizedSubscription), nil
}

func normalizedDoc(t *testing.T, text string, count, skipped int) map[string]any {
	t.Helper()
	r, err := normalizeFixture(text)
	if err != nil {
		t.Fatal(err)
	}
	if r.NodeCount != count || r.Skipped != skipped || r.Format == "" {
		t.Fatalf("unexpected counts: %d/%d", r.NodeCount, r.Skipped)
	}
	raw, _ := json.Marshal(r.Body)
	if _, err := (&engine{}).handle(message{Op: "inspect", Profile: raw}); err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if yaml.Unmarshal([]byte(r.Body), &doc) != nil {
		t.Fatal("unreadable output")
	}
	return doc
}

const fixtureUUID = "00000000-0000-4000-8000-000000000001"
const simpleNode = "{name: 测试节点, type: socks5, server: node.invalid, port: 443}"

func TestNormalizePreservesNativeConfiguration(t *testing.T) {
	for _, text := range []string{
		"# provider\nmode: rule\nproxies: [" + simpleNode + "]\nproxy-groups: [{name: 出口, type: select, proxies: [测试节点,DIRECT]}]\nrules: [\"DOMAIN,api.invalid,出口\", \"MATCH,DIRECT\"]\n",
		"mode: direct\nproxies: [" + simpleNode + "]\n",
		"mode: global\nproxies: [" + simpleNode + "]\n",
		"proxies: [" + simpleNode + "]\nrules: [\"MATCH,测试节点\"]",
		"\ufeff# 纯直连\nmode: rule\nrules:\n  - MATCH,DIRECT\n",
		`{"mode":"rule","proxies":[{"name":"A","type":"http","server":"a.invalid","port":80}],"rules":["MATCH,A"]}`,
	} {
		for _, encoded := range []string{text, base64.RawURLEncoding.EncodeToString([]byte(text))} {
			r, err := normalizeFixture(encoded)
			if err != nil || r.Body != text {
				t.Fatalf("native configuration changed: %v", err)
			}
		}
	}
}

func TestNormalizeProviderFragments(t *testing.T) {
	for _, text := range []string{"proxies: [" + simpleNode + "]", "- " + simpleNode,
		`[{"server":"node.invalid","port":80,"type":"http"}]`,
		`{"version":1,"servers":[{"remarks":"SS","server":"node.invalid","server_port":4321,"method":"aes-128-gcm","password":"test"}]}`,
	} {
		doc := normalizedDoc(t, text, 1, 0)
		g := doc["proxy-groups"].([]any)[0].(map[string]any)
		if g["type"] != "select" || g["proxies"].([]any)[0] != doc["proxies"].([]any)[0].(map[string]any)["name"] ||
			doc["rules"].([]any)[0] != "MATCH,"+g["name"].(string) {
			t.Fatal("missing select group or MATCH")
		}
	}
	doc := normalizedDoc(t, "proxy-providers:\n  remote: {type: http, url: https://provider.invalid/list}\n", 0, 0)
	g := doc["proxy-groups"].([]any)[0].(map[string]any)
	if g["use"].([]any)[0] != "remote" {
		t.Fatal("missing dynamic provider")
	}
	normalizedDoc(t, "proxy-providers:\n  local: {type: inline, payload: ["+simpleNode+"]}", 1, 0)
}

func TestNormalizeBase64AndMixedList(t *testing.T) {
	text := "# ignored\r\nvmess://broken\r\ntrojan://fake@a.invalid:443#同名\nunsupported://bad\nsocks5://b.invalid:1080#同名\nhttps://c.invalid:8443#节点选择"
	for _, enc := range []*base64.Encoding{base64.RawStdEncoding, base64.StdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		data := enc.EncodeToString([]byte(text))
		doc := normalizedDoc(t, "\ufeff"+data[:16]+"\r\n  "+data[16:], 3, 2)
		names := make(map[any]bool)
		for _, value := range doc["proxies"].([]any) {
			name := value.(map[string]any)["name"]
			if names[name] {
				t.Fatal("duplicate node name")
			}
			names[name] = true
		}
		if names[doc["proxy-groups"].([]any)[0].(map[string]any)["name"]] {
			t.Fatal("selector collides with node")
		}
	}
}

func TestNormalizeNodeSchemes(t *testing.T) {
	b64 := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	vmess := b64(`{"add":"node.invalid","port":"443","id":"` + fixtureUUID + `","net":"ws","tls":"tls"}`)
	for _, tt := range []struct{ scheme, link, kind string }{
		{"ss", "ss://" + b64("aes-128-gcm:test") + "@node.invalid:443#A", "ss"},
		{"ss-old", "ss://" + b64("aes-128-gcm:test@node.invalid:443") + "#B", "ss"},
		{"ssr", "ssr://" + b64("node.invalid:443:origin:aes-128-cfb:plain:"+b64("test")+"/?remarks="+b64("test")), "ssr"},
		{"vmess", "vmess://" + vmess + "#A", "vmess"},
		{"vmess-old", "vmess://" + b64("auto:"+fixtureUUID+"@node.invalid:443") + "?obfs=websocket&tls=1", "vmess"},
		{"vmess-aead", "vmess://" + fixtureUUID + "@node.invalid:443?security=tls", "vmess"},
		{"vless", "vless://" + fixtureUUID + "@node.invalid:443?type=grpc&security=tls&serviceName=test", "vless"},
		{"trojan", "trojan://fake@node.invalid:443?type=ws&host=host.invalid", "trojan"},
		{"hysteria", "hysteria://node.invalid:443?auth=test&upmbps=10&downmbps=100", "hysteria"},
		{"hy", "hy://node.invalid:443?auth=test&up=10&down=100", "hysteria"},
		{"hy2", "hy2://fake@node.invalid:443,445-448?sni=cdn.invalid", "hysteria2"},
		{"hysteria2", "hysteria2://fake@node.invalid", "hysteria2"},
		{"realm", "hy2+realm://token@node.invalid:443/id?auth=fake", "hysteria2"},
		{"tuic-v5", "tuic://" + fixtureUUID + ":fake@node.invalid:443", "tuic"},
		{"tuic-v4", "tuic://token@node.invalid:443", "tuic"},
		{"anytls", "anytls://fake@node.invalid:443", "anytls"},
		{"mierus", "mierus://user:fake@node.invalid?port=443&protocol=TCP", "mieru"},
		{"mieru", "mieru://user:fake@node.invalid?port=443&protocol=TCP", "mieru"},
		{"socks", "socks://node.invalid:1080", "socks5"},
		{"socks5h", "socks5h://user:fake@[2001:db8::1]:1080", "socks5"},
		{"socks5", "socks5://" + b64("user:fake") + "@node.invalid:1080", "socks5"},
		{"http", "http://node.invalid:8080", "http"},
		{"https", "https://user:p%3Ass@node.invalid:8443", "http"},
	} {
		t.Run(tt.scheme, func(t *testing.T) {
			doc := normalizedDoc(t, tt.link, 1, 0)
			node := doc["proxies"].([]any)[0].(map[string]any)
			if node["type"] != tt.kind || node["name"] == "" {
				t.Fatal("wrong protocol or name")
			}
			if tt.scheme == "https" && (node["tls"] != true || node["password"] != "p:ss" || node["skip-cert-verify"] == true) {
				t.Fatal("wrong TLS or credentials")
			}
			// Construct lazy adapters only for synthetic samples. Do not create
			// a realm control client, an idle session pool or dial any target.
			if tt.scheme != "realm" && tt.kind != "anytls" {
				proxy, err := adapter.ParseProxy(node)
				if err != nil {
					t.Fatalf("synthetic adapter rejected: %v", err)
				}
				proxy.Close()
			}
		})
	}
}

func TestNormalizeRejectsMalformedInputWithoutSecrets(t *testing.T) {
	for _, input := range []string{"", "not a provider", "<html>fake-secret</html>", `{"error":"fake-secret","code":404}`,
		"https://node.invalid:443/sub?token=fake-secret", "[]", "proxies: []", "rules: [broken]", "proxies: [{name: A}]",
		"rules: [\"MATCH,missing\"]", "proxy-providers: {A: {type: http, url: bad}}",
		"proxies: [" + simpleNode + "]\n---\nsecret: fake-secret", "a: &a [*a]",
		"ss://unsupported:fake-secret@node.invalid:443", "socks5://node.invalid:65536", "vless://fake-secret@node.invalid:443?type=ws&ed=bad",
		"trojan://node.invalid:443", "vmess://bad", "socks5://node.invalid:0", "hy2://fake-secret@node.invalid:443-0",
		strings.Repeat("A", subscriptionLimit+1), strings.Repeat("socks://node.invalid:1080\n", maxSubscriptionNodes+1),
	} {
		result, err := normalizeFixture(input)
		if err == nil || result != nil || strings.Contains(err.Error(), "fake-secret") {
			t.Fatalf("bad rejection at input length %d", len(input))
		}
	}
}
