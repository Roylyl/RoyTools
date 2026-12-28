package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/metacubex/mihomo/component/process"
	cfg "github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/tunnel"
)

// A single established CONNECT stream to a loopback echo server spans every
// change. No TUN, WinINet lease, real provider, DNS or remote request is used.
func openRoutingStream(t *testing.T, port int) func() {
	t.Helper()
	server, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { server.Close() })
	go func() {
		conn, err := server.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = io.Copy(conn, conn)
	}()
	client, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", port), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.Close() })
	reader := bufio.NewReader(client)
	client.SetDeadline(time.Now().Add(3 * time.Second))
	fmt.Fprintf(client, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", server.Addr(), server.Addr())
	resp, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("loopback CONNECT failed: %v", err)
	}
	var next byte
	return func() {
		t.Helper()
		next++
		client.SetDeadline(time.Now().Add(2 * time.Second))
		if _, err := client.Write([]byte{next}); err != nil {
			t.Fatal(err)
		}
		if b, err := reader.ReadByte(); err != nil || b != next {
			t.Fatalf("established stream interrupted: %v", err)
		}
	}
}

func TestLiveRoutingPreservesSession(t *testing.T) {
	oldHome, oldConfig := C.Path.HomeDir(), C.Path.Config()
	home := t.TempDir()
	C.SetHomeDir(home)
	C.SetConfig(filepath.Join(home, "test.yaml"))
	t.Cleanup(func() { C.SetHomeDir(oldHome); C.SetConfig(oldConfig) })
	e := &engine{home: home}
	t.Cleanup(func() { e.close() })
	req := profileRequest{ProfileID: "fixture", Mode: "default", SubscriptionYAML: `mode: direct
proxies:
 - {name: First, type: direct}
 - {name: Second, type: direct}
proxy-groups:
 - {name: Exit, type: select, proxies: [First,Second]}
rule-providers:
  vendor:
    type: inline
    behavior: domain
    payload: [fixture.invalid]
rules:
 - RULE-SET,vendor,DIRECT
 - MATCH,DIRECT
`}
	invoke := func(op string, profile profileRequest) (any, error) {
		data, _ := json.Marshal(profile)
		return e.handle(message{Op: op, Takeover: "fixture", Profile: data})
	}
	if _, err := invoke("start", req); err != nil {
		t.Fatal(err)
	}
	if _, err := e.handle(message{Op: "select", Group: "Exit", Node: "Second"}); err != nil {
		t.Fatal(err)
	}
	port := e.systemPort
	original := tunnel.Proxies()["Exit"]
	vendor := tunnel.RuleProviders()["vendor"]
	send := openRoutingStream(t, port)
	send()
	change := func(mode string, want tunnel.TunnelMode) {
		t.Helper()
		req.Mode = mode
		data, err := invoke("set-routing", req)
		if err != nil {
			t.Fatalf("set %s: %v", mode, err)
		}
		status := data.(map[string]any)
		if !e.running || e.takeover != "fixture" || status["port"] != port || status["mode"] != mode || tunnel.Mode() != want {
			t.Fatalf("wrong active state in %s", mode)
		}
		if tunnel.Proxies()["Exit"] != original || tunnel.RuleProviders()["vendor"] != vendor || status["groups"].([]group)[0].Current != "Second" {
			t.Fatal("subscription or selected node was reset")
		}
		if (e.music != nil) != (mode == "music") || (e.endpoint != nil) != (mode == "music") {
			t.Fatal("incorrect music listener state")
		}
		send()
	}
	req.RulesVersion = "1.0.0"
	req.Rules = []string{"RULE-SET,roytools-rule-direct-01,DIRECT", "MATCH,DIRECT"}
	req.Providers = map[string]string{"direct-01.txt": "first.invalid\n"}
	change("rule", tunnel.Rule)
	key := "roytools-rule-direct-01-v1-0-0"
	matches := func(host string) bool {
		p := tunnel.RuleProviders()[key]
		return p != nil && p.Match(&C.Metadata{Host: host}, C.RuleMatchHelper{})
	}
	if !matches("first.invalid") {
		t.Fatal("missing initial local rule")
	}
	req.Providers["direct-01.txt"] = "second.invalid\n"
	invalid := req
	invalid.Rules = []string{"RULE-SET,roytools-rule-direct-01,DIRECT", "IP-CIDR,bad,DIRECT", "MATCH,DIRECT"}
	if _, err := invoke("set-routing", invalid); err == nil || !matches("first.invalid") || matches("second.invalid") {
		t.Fatal("invalid update reached the live provider")
	}
	change("rule", tunnel.Rule)
	if !matches("second.invalid") || matches("first.invalid") {
		t.Fatal("same-version repair not applied")
	}
	req.Rules = []string{"RULE-SET,roytools-ai-direct-01,DIRECT", "MATCH,DIRECT"}
	change("ai", tunnel.Rule)
	if tunnel.RuleProviders()[key] != nil {
		t.Fatal("retired file provider was retained")
	}
	req.Rules = nil
	req.Providers = nil
	req.MusicDomains = []string{"music.invalid"}
	change("music", tunnel.Rule)
	endpoint := e.endpoint
	change("music", tunnel.Rule)
	if e.endpoint != endpoint {
		t.Fatal("music credentials replaced during refresh")
	}
	invalid = req
	invalid.MusicDomains = nil
	if _, err := invoke("set-routing", invalid); err == nil || e.endpoint != endpoint {
		t.Fatal("invalid update closed music listener")
	}
	invalid = req
	invalid.SubscriptionYAML += "\n# unrelated profile"
	if _, err := invoke("set-routing", invalid); err == nil || e.endpoint != endpoint {
		t.Fatal("changed profile accepted")
	}
	change("global", tunnel.Global)
	if conn, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", endpoint.Port), time.Second); err == nil {
		conn.Close()
		t.Fatal("retired music listener still active")
	}
	change("direct", tunnel.Direct)
	req.Rules = []string{"MATCH,DIRECT"}
	change("rule", tunnel.Rule)
	change("default", tunnel.Direct)
	if err := cfg.ApplyRoyToolsRouting(tunnel.Rule, []string{"MATCH,DIRECT"}, nil, "", false, process.FindProcessStrict); err != nil || tunnel.FindProcessMode() != process.FindProcessStrict {
		t.Fatal("process lookup mode not applied")
	}
	if err := cfg.ApplyRoyToolsRouting(tunnel.Direct, nil, nil, "", false, process.FindProcessOff); err != nil || tunnel.FindProcessMode() != process.FindProcessOff {
		t.Fatal("process lookup mode not restored")
	}
	send()
}
