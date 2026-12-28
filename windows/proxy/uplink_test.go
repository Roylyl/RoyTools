package main

import (
	"bufio"
	"fmt"
	"net"
	"net/netip"
	"testing"

	"github.com/metacubex/mihomo/component/dialer"
	tun "github.com/metacubex/sing-tun"
	"github.com/metacubex/sing/common/control"
)

// Only the in-memory default route and pipe are used. These tests must never
// create an adapter, acquire a proxy lease or contact an installed service.
type mockRoutes struct {
	tun.DefaultInterfaceMonitor
	nic *control.Interface
}

func (r *mockRoutes) DefaultInterface() *control.Interface { return r.nic }

func TestTunnelFollowsUplinkWithoutClosingSession(t *testing.T) {
	prior := dialer.DefaultInterface.Load()
	defer dialer.DefaultInterface.Store(prior)
	wifi := &control.Interface{Name: "Wi-Fi", Index: 1}
	dialer.DefaultInterface.Store(wifi.Name)
	routes := &mockRoutes{nic: wifi}
	client, service := net.Pipe()
	defer client.Close()
	defer service.Close()
	go func() {
		reader := bufio.NewScanner(service)
		for reader.Scan() {
			if reader.Text() != "status" {
				return
			}
			fmt.Fprintln(service, "ready")
		}
	}()
	e := &engine{running: true, takeover: "tun", bridge: client, uplink: &uplinkMonitor{routes: routes, current: wifi}}
	for _, step := range []struct {
		nic     *control.Interface
		want    string
		waiting bool
	}{
		{nil, "Wi-Fi", true},
		{&control.Interface{Name: "RoyTools", Index: 2}, "Wi-Fi", true},
		{wifi, "Wi-Fi", false},
		{&control.Interface{Name: "Ethernet", Index: 3}, "Ethernet", false},
		{nil, "Ethernet", true},
		{wifi, "Wi-Fi", false},
	} {
		routes.nic = step.nic
		status, err := e.handle(message{Op: "status"})
		if err != nil || e.bridge != client || !e.running {
			t.Fatalf("session interrupted: %v", err)
		}
		if status.(map[string]any)["waitingForNetwork"] != step.waiting || dialer.DefaultInterface.Load() != step.want {
			t.Fatalf("unexpected uplink %q, waiting=%v", dialer.DefaultInterface.Load(), status.(map[string]any)["waitingForNetwork"])
		}
	}
}

func TestUplinkDetectsAddressChangeAndIgnoresOwnAdapter(t *testing.T) {
	wifi := &control.Interface{Name: "Wi-Fi", Index: 1}
	routes := &mockRoutes{nic: wifi}
	m := &uplinkMonitor{routes: routes, current: wifi}
	if m.changed() {
		t.Fatal("unchanged interface")
	}
	routes.nic = &control.Interface{Name: wifi.Name, Index: 1, Addresses: []netip.Prefix{netip.MustParsePrefix("192.0.2.12/24")}}
	if !m.changed() {
		t.Fatal("missed same-interface DHCP address change")
	}
	routes.nic = &control.Interface{Name: "ROYTOOLS-TUN", Index: 2}
	if !m.changed() || m.current != nil {
		t.Fatal("selected own legacy adapter")
	}
	routes.nic = nil
	if m.changed() {
		t.Fatal("network is still down")
	}
}
