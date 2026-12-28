package config

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"

	"github.com/metacubex/mihomo/adapter"
	"github.com/metacubex/mihomo/adapter/outbound"
	"github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	rp "github.com/metacubex/mihomo/rules/provider"
	"github.com/metacubex/mihomo/tunnel"
	"golang.org/x/text/encoding/unicode"
)

func TestSubscriptionDraft(t *testing.T) {
	file := filepath.Join(t.TempDir(), "config.yaml")
	link := "trojan://test@example.invalid:443#demo"
	utf16, err := unicode.UTF16(unicode.BigEndian, unicode.UseBOM).NewEncoder().Bytes([]byte(link))
	if err != nil {
		t.Fatal(err)
	}
	for _, input := range []string{link, base64.RawURLEncoding.EncodeToString([]byte(link)), string(utf16),
		"{\"outbounds\":[{\"type\":\"socks\",\"server\":\"127.0.0.1\",\"server_port\":1080}]}"} {
		if err := os.WriteFile(file, []byte(input), 0600); err != nil {
			t.Fatal(err)
		}
		if err := normalizeProfile(file); err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := config.UnmarshalRawConfig(data)
		if err != nil || len(raw.Proxy) != 1 || len(raw.ProxyGroup) != 1 || len(raw.Rule) != 1 {
			t.Fatal("invalid normalized profile")
		}
		if err := normalizeProfile(file); err != nil {
			t.Fatal(err)
		}
		next, err := os.ReadFile(file)
		if err != nil || string(data) != string(next) {
			t.Fatal("second validation changed a complete profile")
		}
	}
}

func TestLiveRoutingWithLocalProviders(t *testing.T) {
	path := t.TempDir()
	previous := C.Path.HomeDir()
	C.SetHomeDir(path)
	// Normally initialized by config.parseRuleProviders during full startup.
	rp.SetTunnel(tunnel.Tunnel)
	original, providers := tunnel.Proxies(), tunnel.Providers()
	mode, lookup := tunnel.Mode(), tunnel.FindProcessMode()
	activeRouting = &routingBase{path: path, mode: mode, processMode: lookup}
	t.Cleanup(func() {
		ApplySessionRouting(path, "{}")
		activeRouting = nil
		ClearOverride(OverrideSlotSession)
		tunnel.UpdateProxies(original, providers)
		C.SetHomeDir(previous)
	})
	direct := adapter.NewProxy(outbound.NewDirect())
	tunnel.UpdateProxies(map[string]C.Proxy{"DIRECT": direct, "GLOBAL": direct}, nil)
	folder := filepath.Join(path, "providers", "ai-routing")
	if err := os.MkdirAll(folder, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(folder, "direct-01-v3-2-0.txt"), []byte("example.invalid\n"), 0600); err != nil {
		t.Fatal(err)
	}
	const policy = "{\"mode\":\"rule\",\"roytools-preset\":\"ai\",\"roytools-proxy-rules\":[\"RULE-SET,roytools-ai-direct-01-v3-2-0,DIRECT\",\"MATCH,GLOBAL\"],\"roytools-proxy-rule-providers\":{\"roytools-ai-direct-01-v3-2-0\":{\"type\":\"file\",\"behavior\":\"domain\",\"format\":\"text\",\"path\":\"ai-routing/direct-01-v3-2-0.txt\"}}}"
	if !ApplySessionRouting(path, policy) || tunnel.RuleProviders()["roytools-ai-direct-01-v3-2-0"] == nil {
		t.Fatal("file preset did not load")
	}
	if !ApplySessionRouting(path, "{\"mode\":\"global\"}") || tunnel.Mode() != tunnel.Global || tunnel.RuleProviders()["roytools-ai-direct-01-v3-2-0"] != nil || tunnel.Proxies()["DIRECT"] != direct {
		t.Fatal("global switch replaced session or kept stale provider")
	}
}
