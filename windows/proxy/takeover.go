// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"

	"github.com/metacubex/mihomo/component/dialer"
	"golang.org/x/sys/windows"
)

// Keep OS effects behind this boundary so the transition can be exercised
// with an in-memory service pipe and no access to WinINet or the SCM.
type takeoverOps struct {
	prepare func(string, int) error
	connect func(int) (net.Conn, error)
	acquire func(string, int) error
	release func(string) error
	retain  func(string, int) error
	active  func() (bool, error)
}

var windowsTakeover = takeoverOps{
	prepare: prepareTunnelSwitch, connect: connectTunnel,
	acquire: acquireWinInet, release: releaseWinInet, retain: retainSystemProxy,
	active: activeRoyToolsAdapter,
}

func prepareTunnelSwitch(home string, port int) error {
	if err := requireTunnelService(); err != nil {
		return err
	}
	// WFP strict-route permits bound DNS sockets from the installed image.
	// Refuse to activate TUN from another image, leaving system proxy intact.
	programs, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	image, imageErr := os.Executable()
	if err != nil || imageErr != nil || !strings.EqualFold(filepath.Clean(image), filepath.Join(programs, serviceName, "RoyTools-Core.exe")) {
		return errors.New("请在设置中授权或修复代理服务后重新连接，当前系统代理已保留")
	}
	l, err := readLease(home)
	if err != nil || l.Applied.Server != fmt.Sprintf("127.0.0.1:%d", port) {
		return errors.New("无法确认当前系统代理恢复记录")
	}
	return checkSystemProxy(port)
}

func retainSystemProxy(home string, port int) error {
	if checkSystemProxy(port) == nil {
		return nil
	}
	// A failed write notification or lease removal may follow a successful
	// restore. Only undo our own restore, never another app's settings.
	l, err := readLease(home)
	if err != nil || l.Applied.Server != fmt.Sprintf("127.0.0.1:%d", port) {
		return errProxyChanged
	}
	current, err := readOptions()
	if err != nil || current != l.Before {
		return errProxyChanged
	}
	if err := writeOptions(l.Applied); err != nil {
		return err
	}
	return checkSystemProxy(port)
}

func (e *engine) confirmTunnelRelease(active func() (bool, error)) {
	if e.tunnelReleasePending {
		if up, err := active(); err != nil || up {
			e.takeoverWarning = "系统代理已就绪，正在等待虚拟网卡释放"
			return
		}
	}
	e.tunnelReleasePending = false
	e.takeoverWarning = ""
	dialer.DefaultInterface.Store(e.systemBinding)
	refreshDNSAndInterfaces()
}

func (e *engine) leaveTunnel(ops takeoverOps) {
	// Keep the physical binding until the virtual routes are really gone.
	// Losing a stop reply does not invalidate the working WinINet listener.
	e.tunnelReleasePending = e.closeTunnel() != nil
	e.confirmTunnelRelease(ops.active)
}

func (e *engine) switchTakeover(target string, ops takeoverOps) error {
	if !e.running || e.systemPort <= 0 || (e.takeover != "system" && e.takeover != "tun") {
		return errors.New("请先连接代理")
	}
	if target == e.takeover {
		return nil
	}
	switch target {
	case "tun":
		if e.tunnelReleasePending {
			e.confirmTunnelRelease(ops.active)
			if e.tunnelReleasePending {
				return errors.New("RoyTools虚拟网卡尚未释放，请稍后重试")
			}
		}
		if err := ops.prepare(e.home, e.systemPort); err != nil {
			return err
		}
		e.refreshUplink(false)
		if e.uplink == nil || e.uplink.current == nil {
			return errNoUplink
		}
		// Only new dials change. The same listeners, proxies, trackers and
		// selector instances serve both paths throughout the handover.
		e.systemBinding = dialer.DefaultInterface.Load()
		dialer.DefaultInterface.Store(e.uplink.current.Name)
		refreshDNSAndInterfaces()
		conn, err := ops.connect(e.systemPort)
		if err != nil {
			dialer.DefaultInterface.Store(e.systemBinding)
			refreshDNSAndInterfaces()
			return err
		}
		e.bridge = conn
		if err := ops.release(e.home); err != nil {
			if ops.retain(e.home, e.systemPort) == nil {
				e.leaveTunnel(ops)
				return errors.New("无法还原Windows系统代理设置，已保留原接管方式")
			}
			// Neither a confirmed system proxy nor a safe rollback remains.
			// Preserve the verified tunnel and the on-disk recovery record.
			e.takeoverWarning = "TUN已就绪，Windows系统代理恢复记录仍需处理"
		}
		e.takeover = "tun"
	case "system":
		if err := ops.acquire(e.home, e.systemPort); err != nil {
			// acquire may have created the lease before WinINet rejected a write.
			return errors.Join(err, ops.release(e.home))
		}
		e.takeover = "system"
		e.leaveTunnel(ops)
	default:
		return errors.New("无效接管方式")
	}
	return nil
}
