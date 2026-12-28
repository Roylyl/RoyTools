package main

import (
	"errors"
	"net"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/metacubex/mihomo/component/dialer"
	"github.com/metacubex/sing/common/control"
)

// Synchronous, memory-only service reply with a visible stop boundary.
type switchPipe struct {
	net.Conn
	ack    *strings.Reader
	stop   func()
	closed bool
}

func (p *switchPipe) SetDeadline(time.Time) error { return nil }
func (p *switchPipe) Read(b []byte) (int, error)  { return p.ack.Read(b) }
func (p *switchPipe) Write(b []byte) (int, error) {
	if string(b) != "stop\n" {
		return 0, errors.New("unexpected service command")
	}
	p.stop()
	return len(b), nil
}
func (p *switchPipe) Close() error { p.closed = true; return nil }

func newSwitchFixture(t *testing.T) (*engine, *switchPipe, *takeoverOps) {
	t.Helper()
	before := dialer.DefaultInterface.Load()
	oldOps := windowsTakeover
	t.Cleanup(func() {
		dialer.DefaultInterface.Store(before)
		windowsTakeover = oldOps
	})
	dialer.DefaultInterface.Store("original")
	nic := &control.Interface{Name: "Wi-Fi", Index: 3}
	e := &engine{
		running: true, takeover: "system", systemPort: 23456,
		endpoint: &listenerState{Port: 23457},
		order:    routeSelection{nodes: []string{"A", "B"}, target: "B"},
		uplink:   &uplinkMonitor{routes: &mockRoutes{nic: nic}, current: nic},
	}
	pipe := &switchPipe{ack: strings.NewReader("stopped\n"), stop: func() {}}
	windowsTakeover = takeoverOps{
		prepare: func(string, int) error { return nil },
		connect: func(port int) (net.Conn, error) {
			if port != 23456 || dialer.DefaultInterface.Load() != "Wi-Fi" || e.takeover != "system" {
				t.Fatal("TUN must start on the same listener with uplink bound and system proxy still live")
			}
			return pipe, nil
		},
		acquire: func(_ string, port int) error {
			if port != 23456 || e.bridge != pipe || pipe.closed || e.takeover != "tun" {
				t.Fatal("TUN was released before WinINet acquisition")
			}
			return nil
		},
		release: func(string) error {
			if e.bridge != pipe || pipe.closed {
				t.Fatal("released system proxy without a ready TUN")
			}
			return nil
		},
		retain: func(string, int) error { return nil },
		active: func() (bool, error) { return false, nil },
	}
	return e, pipe, &windowsTakeover
}

func TestSwitchTakeoverRPCPreservesListenersAndSelection(t *testing.T) {
	e, pipe, ops := newSwitchFixture(t)
	endpoint := e.endpoint
	acquired := false
	acquire := ops.acquire
	ops.acquire = func(home string, port int) error {
		err := acquire(home, port)
		acquired = err == nil
		return err
	}
	pipe.stop = func() {
		if !acquired {
			t.Fatal("stopped TUN before WinINet was verified")
		}
	}
	for _, target := range []string{"tun", "tun", "system", "system"} {
		data, err := e.handle(message{Op: "switch-takeover", Takeover: target})
		if err != nil {
			t.Fatal(err)
		}
		status := data.(map[string]any)
		if status["takeover"] != target || status["port"] != 23456 || status["musicProxy"] != endpoint || !e.running ||
			!slices.Equal(status["nodes"].([]string), []string{"A", "B"}) || e.order.target != "B" {
			t.Fatal("handover replaced the active session or routing selection")
		}
	}
	if !pipe.closed || e.bridge != nil || dialer.DefaultInterface.Load() != "original" {
		t.Fatal("service pipe or outbound binding leaked after handover")
	}
}

func TestSwitchToTunnelRollsBackFailure(t *testing.T) {
	for _, fail := range []string{"service", "offline", "connect", "release"} {
		t.Run(fail, func(t *testing.T) {
			e, pipe, ops := newSwitchFixture(t)
			failure := errors.New("test")
			switch fail {
			case "service":
				ops.prepare = func(string, int) error { return failure }
			case "offline":
				e.uplink.routes.(*mockRoutes).nic = nil
			case "connect":
				ops.connect = func(int) (net.Conn, error) { return nil, failure }
			case "release":
				ops.release = func(string) error { return failure }
			}
			_, err := e.handle(message{Op: "switch-takeover", Takeover: "tun"})
			if err == nil || e.takeover != "system" || !e.running || e.bridge != nil ||
				dialer.DefaultInterface.Load() != "original" || pipe.closed != (fail == "release") {
				t.Fatalf("failed transition did not preserve original system proxy: %v", err)
			}
		})
	}
}

func TestSwitchToSystemFailureKeepsTunnel(t *testing.T) {
	e, pipe, ops := newSwitchFixture(t)
	if err := e.switchTakeover("tun", *ops); err != nil {
		t.Fatal(err)
	}
	ops.acquire = func(string, int) error { return errors.New("simulated WinINet write failure") }
	restored := false
	ops.release = func(string) error { restored = true; return nil }
	if err := e.switchTakeover("system", *ops); err == nil || !restored || pipe.closed || e.bridge != pipe ||
		e.takeover != "tun" || dialer.DefaultInterface.Load() != "Wi-Fi" {
		t.Fatal("WinINet failure interrupted the TUN session")
	}
}

func TestHandoverKeepsReadyPathIfOldReleaseUnconfirmed(t *testing.T) {
	e, pipe, ops := newSwitchFixture(t)
	ops.release = func(string) error { return errors.New("late WinINet failure") }
	ops.retain = func(string, int) error { return errProxyChanged }
	if err := e.switchTakeover("tun", *ops); err != nil || e.takeover != "tun" || e.takeoverWarning == "" || pipe.closed {
		t.Fatal("lost working tunnel after unsafe rollback")
	}
	pipe.ack = strings.NewReader("unconfirmed\n")
	up := true
	ops.active = func() (bool, error) { return up, nil }
	if err := e.switchTakeover("system", *ops); err != nil || e.takeover != "system" ||
		!e.tunnelReleasePending || dialer.DefaultInterface.Load() != "Wi-Fi" {
		t.Fatal("lost system proxy or cleared binding while TUN route might remain")
	}
	up = false
	e.confirmTunnelRelease(ops.active)
	if e.tunnelReleasePending || e.takeoverWarning != "" || dialer.DefaultInterface.Load() != "original" {
		t.Fatal("did not finish deferred release")
	}
}

func TestSwitchRejectsInactiveOrInvalidTarget(t *testing.T) {
	for _, e := range []*engine{{}, {running: true, takeover: "fixture", systemPort: 23456}, {running: true, takeover: "system", systemPort: 23456}} {
		if err := e.switchTakeover("fixture", takeoverOps{}); err == nil {
			t.Fatal("accepted invalid switch")
		}
	}
}
