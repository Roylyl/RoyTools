// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"errors"

	"github.com/metacubex/mihomo/component/dialer"
	"github.com/metacubex/mihomo/component/iface"
	"github.com/metacubex/mihomo/component/resolver"
	"github.com/metacubex/mihomo/listener/sing_tun"
	"github.com/metacubex/mihomo/log"
	tun "github.com/metacubex/sing-tun"
	"github.com/metacubex/sing/common/control"
)

// The service owns the TUN. Its auto-detect-interface cannot update the separate
// user process that opens outbound sockets. Follow the same Windows route monitor
// in that process, excluding our own adapter even if Windows ranks it first.
type uplinkMonitor struct {
	network tun.NetworkUpdateMonitor
	routes  tun.DefaultInterfaceMonitor
	current *control.Interface
}

func startUplinkMonitor() (*uplinkMonitor, error) {
	network, err := tun.NewNetworkUpdateMonitor(log.SingLogger)
	if err != nil {
		return nil, err
	}
	if err = network.Start(); err != nil {
		network.Close()
		return nil, err
	}
	routes, err := tun.NewDefaultInterfaceMonitor(network, log.SingLogger,
		tun.DefaultInterfaceMonitorOptions{InterfaceFinder: sing_tun.DefaultInterfaceFinder})
	if err != nil {
		network.Close()
		return nil, err
	}
	if err = routes.Start(); err != nil {
		routes.Close()
		network.Close()
		return nil, err
	}
	m := &uplinkMonitor{network: network, routes: routes}
	m.current = m.read()
	return m, nil
}

func (m *uplinkMonitor) close() {
	if m != nil {
		m.routes.Close()
		m.network.Close()
	}
}

func (m *uplinkMonitor) read() *control.Interface {
	nic := m.routes.DefaultInterface()
	if nic == nil || isRoyToolsAdapter(nic.Name) {
		return nil
	}
	return nic
}

func (m *uplinkMonitor) changed() bool {
	prev, next := m.current, m.read()
	m.current = next
	return prev != next && (prev == nil || next == nil || !prev.Equals(*next))
}

var errNoUplink = errors.New("暂时没有可用的网络连接")

func (e *engine) refreshUplink(resume bool) {
	// Resume notifications can arrive without a matching interface event.
	if resume {
		if fresh, err := startUplinkMonitor(); err == nil {
			e.uplink.close()
			e.uplink = fresh
		}
	}
	if !resume && (e.uplink == nil || !e.uplink.changed()) {
		return
	}
	// Never clear a TUN binding while offline. An unbound socket can loop
	// back through our own virtual adapter. Existing TCP sessions stay open.
	if (e.takeover == "tun" || e.tunnelReleasePending) && e.uplink != nil && e.uplink.current != nil {
		dialer.DefaultInterface.Store(e.uplink.current.Name)
	}
	refreshDNSAndInterfaces()
}

func refreshDNSAndInterfaces() {
	iface.FlushCache()
	resolver.ResetConnection()
	resolver.ClearCache()
}
