// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/hub/executor"
	"github.com/metacubex/mihomo/listener"
	lc "github.com/metacubex/mihomo/listener/config"
	"github.com/metacubex/mihomo/tunnel"
	"github.com/metacubex/mihomo/tunnel/statistic"
	"github.com/tailscale/go-winio"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
)

const serviceName = "RoyToolsTunnel"
const tunDevice = "RoyTools"
const legacyTunDevice = "RoyTools-TUN"
const pipePath = "\\\\.\\pipe\\RoyTools.Tunnel.v1"
const tunnelStart = "start-v2 "

func isRoyToolsAdapter(name string) bool {
	return strings.EqualFold(name, tunDevice) || strings.EqualFold(name, legacyTunDevice)
}

func adapterIsUp() bool {
	nic, err := net.InterfaceByName(tunDevice)
	return err == nil && nic.Flags&net.FlagUp != 0
}

func activeRoyToolsAdapter() (bool, error) {
	adapters, err := net.Interfaces()
	if err != nil {
		return false, err
	}
	for _, adapter := range adapters {
		if isRoyToolsAdapter(adapter.Name) && adapter.Flags&net.FlagUp != 0 {
			return true, nil
		}
	}
	return false, nil
}

func waitForAdapter() bool {
	// The Mihomo stack and routes have started. Windows can publish the adapter
	// state slightly later; skip the wait entirely if it is visible already.
	deadline := time.Now().Add(time.Second)
	for !adapterIsUp() {
		if !time.Now().Before(deadline) {
			return false
		}
		time.Sleep(40 * time.Millisecond)
	}
	return true
}

// Query-only handles work from a standard user account and do not depend on
// the display language or the text encoding used by sc.exe.
func serviceState() string {
	scm, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return "unknown"
	}
	defer windows.CloseServiceHandle(scm)
	name, _ := windows.UTF16PtrFromString(serviceName)
	handle, err := windows.OpenService(scm, name, windows.SERVICE_QUERY_STATUS)
	if errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
		return "absent"
	}
	if err != nil {
		return "unknown"
	}
	defer windows.CloseServiceHandle(handle)
	var status windows.SERVICE_STATUS
	if windows.QueryServiceStatus(handle, &status) != nil {
		return "unknown"
	}
	if status.CurrentState == windows.SERVICE_RUNNING {
		return "ready"
	}
	return "installed"
}

func requireTunnelService() error {
	switch serviceState() {
	case "installed":
		return errors.New("RoyTools代理服务已停止，请在设置中选择「授权或修复」")
	case "ready":
		return nil
	default:
		return errors.New("无法使用RoyTools代理服务，请在设置中授权或修复")
	}
}

func connectTunnel(port int) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, err := winio.DialPipeContext(ctx, pipePath)
	if err != nil {
		return nil, errors.New("无法连接RoyTools代理服务，请在设置中安装或修复服务")
	}
	if err = requestTunnel(conn, port); err != nil {
		conn.Close()
		return nil, err
	}
	return conn, nil
}

func (e *engine) checkTunnel() error {
	e.bridge.SetDeadline(time.Now().Add(2 * time.Second))
	defer e.bridge.SetDeadline(time.Time{})
	// Commands share a line-oriented pipe. After a read timeout, consume
	// the delayed reply before sending another status request.
	if !e.probePending {
		if _, err := fmt.Fprintln(e.bridge, "status"); err != nil {
			return errTunnelLost
		}
		e.probePending = true
	}
	var reply string
	_, err := fmt.Fscanln(e.bridge, &reply)
	var timeout net.Error
	if errors.As(err, &timeout) && timeout.Timeout() {
		return errProbeFailed
	}
	e.probePending = false
	if err != nil || reply != "ready" {
		return errTunnelLost
	}
	return nil
}

func requestTunnel(conn net.Conn, port int) error {
	if err := conn.SetDeadline(time.Now().Add(25 * time.Second)); err != nil {
		return err
	}
	defer conn.SetDeadline(time.Time{})
	if _, err := fmt.Fprintf(conn, "%s%d\n", tunnelStart, port); err != nil {
		return errors.New("无法连接RoyTools代理服务，请在设置中修复服务")
	}
	var ack string
	if _, err := fmt.Fscanln(conn, &ack); err != nil {
		if timeout, ok := err.(net.Error); ok && timeout.Timeout() {
			return errors.New("RoyTools虚拟网卡启动超时")
		}
		return errors.New("RoyTools代理服务未完成启动，请在设置中修复服务")
	}
	switch ack {
	case "ready":
		return nil
	case "busy":
		return errors.New("已有名为RoyTools的网络适配器，无法创建虚拟网卡")
	default:
		return errors.New("RoyTools虚拟网卡初始化失败")
	}
}

type tunService struct{ sid string }

func runService(sid string) {
	s, err := windows.StringToSid(sid)
	if err != nil || s.String() != sid {
		os.Exit(2)
	}
	if svc.Run(serviceName, &tunService{sid}) != nil {
		os.Exit(1)
	}
}
func (s *tunService) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	// Only the installing user's SID and LocalSystem can request a session. All input
	// is a single loopback port; no program names, paths, profiles or commands are accepted.
	ln, err := winio.ListenPipe(pipePath, &winio.PipeConfig{SecurityDescriptor: "D:P(D;;GA;;;NU)(A;;GA;;;SY)(A;;GRGW;;;" + s.sid + ")"})
	if err != nil {
		return false, 1
	}
	exe, err := os.Executable()
	if err != nil {
		ln.Close()
		return false, 1
	}
	// A newly created directory beneath the installed image is never sourced from a user profile.
	work, err := os.MkdirTemp(filepath.Dir(exe), "service-session-")
	if err != nil {
		ln.Close()
		return false, 1
	}
	C.SetHomeDir(work)
	defer os.RemoveAll(work)
	var guard sync.Mutex
	var active net.Conn
	done := make(chan struct{})
	stopping := make(chan struct{})
	go func() {
		defer close(done)
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			guard.Lock()
			select {
			case <-stopping:
				guard.Unlock()
				c.Close()
				return
			default:
			}
			active = c
			guard.Unlock()
			s.session(c)
			c.Close()
			guard.Lock()
			active = nil
			guard.Unlock()
		}
	}()
	status <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for req := range requests {
		if req.Cmd == svc.Interrogate {
			status <- req.CurrentStatus
			continue
		}
		if req.Cmd == svc.Stop || req.Cmd == svc.Shutdown {
			break
		}
	}
	status <- svc.Status{State: svc.StopPending}
	close(stopping)
	ln.Close()
	guard.Lock()
	if active != nil {
		active.Close()
	}
	guard.Unlock()
	<-done
	return false, 0
}
func (s *tunService) session(conn net.Conn) {
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	reader := bufio.NewReaderSize(conn, 64)
	line, err := reader.ReadSlice('\n')
	if err != nil {
		return
	}
	value, ok := strings.CutPrefix(strings.TrimSpace(string(line)), tunnelStart)
	if !ok {
		return
	}
	port, err := strconv.Atoi(value)
	if err != nil || port < 1024 || port > 65535 {
		return
	}
	conn.SetReadDeadline(time.Time{})
	adapters, err := net.Interfaces()
	if err != nil {
		fmt.Fprintln(conn, "failed")
		return
	}
	for _, adapter := range adapters {
		if !strings.EqualFold(adapter.Name, tunDevice) {
			continue
		}
		fmt.Fprintln(conn, "busy")
		return
	}
	// SOCKS terminates in the ordinary user's Mihomo process. Its sockets are
	// bound to the original uplink before these routes are installed.
	doc := map[string]any{
		"mode": "rule", "log-level": "silent", "allow-lan": false, "ipv6": true,
		"proxies": []any{map[string]any{"name": "RoyToolsCore", "type": "socks5", "server": "127.0.0.1", "port": port, "udp": true}},
		"rules":   []string{"MATCH,RoyToolsCore"},
		"dns":     map[string]any{"enable": true, "ipv6": true, "enhanced-mode": "fake-ip", "fake-ip-range": "198.18.0.1/16", "nameserver": []string{"https://1.1.1.1/dns-query#RoyToolsCore", "https://9.9.9.9/dns-query#RoyToolsCore"}},
		"tun":     map[string]any{"enable": true, "device": tunDevice, "stack": "mixed", "auto-route": true, "strict-route": true, "auto-detect-interface": true, "dns-hijack": []string{"any:53", "tcp://any:53"}},
	}
	b, _ := json.Marshal(doc)
	cfg, err := config.Parse(b)
	if err != nil {
		fmt.Fprintln(conn, "invalid")
		return
	}
	executor.ApplyConfig(cfg, true)
	finalReply := ""
	defer func() {
		// Closing the owning pipe also releases the adapter after a client crash.
		listener.ReCreateTun(lc.Tun{}, tunnel.Tunnel)
		statistic.DefaultManager.Range(func(c statistic.Tracker) bool { c.Close(); return true })
		executor.Shutdown()
		if finalReply == "stopped" {
			if active, err := activeRoyToolsAdapter(); active || err != nil {
				finalReply = "unconfirmed"
			}
		}
		if finalReply != "" {
			fmt.Fprintln(conn, finalReply)
		}
	}()
	if state := listener.GetTunConf(); !state.Enable || state.Device != tunDevice || !waitForAdapter() {
		finalReply = "failed"
		return
	}
	if _, err := fmt.Fprintln(conn, "ready"); err != nil {
		return
	}
	for {
		line, err := reader.ReadSlice('\n')
		if err != nil {
			break
		}
		command := strings.TrimSpace(string(line))
		if command != "status" {
			if command == "stop" {
				finalReply = "stopped"
			}
			break
		}
		// Windows can publish a transient adapter-down state on wake. The
		// client confirms persistent failure before releasing the session.
		reply := "ready"
		if !adapterIsUp() {
			reply = "pending"
		}
		if _, err := fmt.Fprintln(conn, reply); err != nil {
			break
		}
	}
}
