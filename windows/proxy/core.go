// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/metacubex/mihomo/adapter/inbound"
	"github.com/metacubex/mihomo/adapter/outboundgroup"
	cfg "github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/hub/executor"
	"github.com/metacubex/mihomo/listener"
	la "github.com/metacubex/mihomo/listener/auth"
	lc "github.com/metacubex/mihomo/listener/config"
	proxyhttp "github.com/metacubex/mihomo/listener/http"
	"github.com/metacubex/mihomo/listener/mixed"
	mihomolog "github.com/metacubex/mihomo/log"
	"github.com/metacubex/mihomo/tunnel"
	"github.com/metacubex/mihomo/tunnel/statistic"
	"golang.org/x/sys/windows"
	"gopkg.in/yaml.v3"
)

type message struct {
	ID                        int
	Op, Node, Group, Takeover string
	Profile                   json.RawMessage
	Resume                    bool
}
type group struct {
	Name       string   `json:"name"`
	Nodes      []string `json:"nodes"`
	Current    string   `json:"current"`
	Selectable bool     `json:"selectable"`
}
type listenerState struct {
	Port     int    `json:"port"`
	Username string `json:"username"`
	Password string `json:"password"`
	Host     string `json:"host"`
}
type engine struct {
	home                 string
	running              bool
	order                routeSelection
	routing              routingSession
	music                *proxyhttp.Listener
	endpoint             *listenerState
	lan                  *lanProxy
	systemPort           int
	bridge               net.Conn
	probePending         bool
	takeover             string
	uplink               *uplinkMonitor
	tunnelReleasePending bool
	takeoverWarning      string
	systemBinding        string
}

func (e *engine) closeTunnel() error {
	if e.bridge != nil {
		var ack string
		if e.probePending {
			// Drain a delayed status before writing to a backpressured pipe.
			e.bridge.SetReadDeadline(time.Now().Add(2 * time.Second))
			fmt.Fscanln(e.bridge, &ack)
			e.probePending = false
		}
		e.bridge.SetDeadline(time.Now().Add(8 * time.Second))
		_, writeErr := fmt.Fprintln(e.bridge, "stop")
		_, readErr := fmt.Fscanln(e.bridge, &ack)
		e.bridge.Close()
		e.bridge = nil
		if writeErr != nil || readErr != nil || ack != "stopped" {
			return errors.New("虚拟网卡尚未确认释放")
		}
	}
	return nil
}

func (e *engine) close() error {
	e.uplink.close()
	e.uplink = nil
	tunErr := e.closeTunnel()
	if e.tunnelReleasePending {
		tunErr = errors.New("虚拟网卡尚未确认释放")
	}
	e.tunnelReleasePending = false
	e.takeoverWarning = ""
	e.systemBinding = ""
	restoreErr := releaseWinInet(e.home)
	if e.music != nil {
		e.music.Close()
		e.music = nil
	}
	e.endpoint = nil
	if e.lan != nil {
		e.lan.listener.Close()
		e.lan = nil
	}
	if e.running {
		listener.ReCreateMixed(0, tunnel.Tunnel)
		statistic.DefaultManager.Range(func(c statistic.Tracker) bool { c.Close(); return true })
		executor.Shutdown()
		e.running = false
	}
	e.routing.releaseFiles()
	e.routing = routingSession{}
	e.takeover = ""
	return errors.Join(tunErr, restoreErr)
}
func (e *engine) status() any {
	globalChoices := []string{}
	if p := tunnel.Proxies()["GLOBAL"]; p != nil {
		if g, ok := p.Adapter().(outboundgroup.ProxyGroup); ok {
			if _, selectable := g.(outboundgroup.SelectAble); selectable {
				for _, member := range g.Proxies() {
					if usableTarget(member.Name()) {
						globalChoices = append(globalChoices, member.Name())
					}
				}
			}
		}
	}
	groups := []group{}
	for _, name := range e.order.groups {
		p := tunnel.Proxies()[name]
		if p == nil {
			continue
		}
		g, ok := p.Adapter().(outboundgroup.ProxyGroup)
		if !ok {
			continue
		}
		_, selectable := g.(outboundgroup.SelectAble)
		row := group{Name: name, Current: g.Now(), Selectable: selectable, Nodes: []string{}}
		for _, member := range g.Proxies() {
			row.Nodes = append(row.Nodes, member.Name())
		}
		groups = append(groups, row)
	}
	up, down := statistic.DefaultManager.Now()
	lanPort := 0
	if e.lan != nil {
		lanPort = e.lan.endpoint.Port
	}
	return map[string]any{
		"groups": groups, "nodes": e.order.nodes, "globalChoices": globalChoices, "up": up, "down": down,
		"port": e.systemPort, "lanPort": lanPort, "musicProxy": e.endpoint,
		"waitingForNetwork": e.uplink != nil && e.uplink.current == nil, "takeover": e.takeover,
		"mode": e.routing.mode, "rulesVersion": e.routing.version,
		"tunnelReleasePending": e.tunnelReleasePending, "takeoverWarning": e.takeoverWarning,
	}
}

// Mihomo's mixed listener needs the same port for both transports.
// Windows can allocate a free TCP port that is already in use for UDP.
func localPort() (int, error) {
	var lastErr error
	for i := 0; i < 16; i++ {
		// Ephemeral TCP allocations on Windows are sequential. If the first
		// port collides with a UDP reservation, skip that whole neighbourhood.
		port := 0
		if i > 0 {
			port = 16384 + rand.IntN(65536-16384)
		}
		ln, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			lastErr = err
			continue
		}
		addr := ln.Addr().(*net.TCPAddr)
		udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: addr.IP, Port: addr.Port})
		ln.Close()
		lastErr = err
		if err == nil {
			udp.Close()
			return addr.Port, nil
		}
	}
	return 0, fmt.Errorf("未找到可同时监听TCP和UDP的本地端口：%w", lastErr)
}
func checkMixed(port int) error {
	socket, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", port), 2*time.Second)
	if err != nil {
		return err
	}
	defer socket.Close()
	socket.SetDeadline(time.Now().Add(2 * time.Second))
	if _, err = socket.Write([]byte{5, 1, 0}); err != nil {
		return err
	}
	var reply [2]byte
	if _, err = io.ReadFull(socket, reply[:]); err != nil {
		return err
	}
	if reply != [2]byte{5, 0} {
		return errors.New("本地SOCKS5监听未就绪")
	}
	return nil
}

func explainConfigError(err error) error {
	message := strings.ToLower(err.Error())
	for _, dataset := range []string{"mmdb", "geoip.dat", "geosite.dat", "asn.mmdb"} {
		if strings.Contains(message, "can't download "+dataset) {
			return errors.New("分流规则所需的Mihomo地理库不可用，请安装包含离线地理库的新版RoyTools")
		}
	}
	for _, section := range []string{"rules[", "roytools proxy rules["} {
		if rest, ok := strings.CutPrefix(message, section); ok {
			if index, _, ok := strings.Cut(rest, "]"); ok {
				if number, err := strconv.Atoi(index); err == nil {
					name := "订阅配置"
					if section == "roytools proxy rules[" {
						name = "RoyTools仓库"
					}
					return fmt.Errorf("%s的第%d条分流规则无法载入，请检查对应规则来源", name, number+1)
				}
			}
		}
	}
	return errors.New("核心无法载入当前配置或分流规则")
}

func makeWindowsLANProxy(port int) (*lanProxy, error) {
	// Winsock can otherwise allow an INADDR_ANY listener to share a port with
	// another application's specific-address listener. Claim the TCP port exclusively.
	config := &net.ListenConfig{Control: func(_, _ string, c syscall.RawConn) error {
		var err error
		if outer := c.Control(func(fd uintptr) {
			err = windows.SetsockoptInt(windows.Handle(fd), windows.SOL_SOCKET, ^windows.SO_REUSEADDR, 1)
		}); outer != nil {
			return outer
		}
		return err
	}}
	srv, err := mixed.NewWithConfig(lc.AuthServer{Enable: true, Listen: fmt.Sprintf("0.0.0.0:%d", port), AuthStore: la.Nil},
		lanListenConfig{config}, tunnel.Tunnel, inbound.WithInName("roytools-lan"))
	if err != nil {
		return nil, errors.New("局域网共享端口已占用或不可用")
	}
	return &lanProxy{listener: srv, endpoint: lanEndpoint{Port: port}}, nil
}
func (e *engine) handle(m message) (any, error) {
	switch m.Op {
	case "normalize-subscription":
		return normalizeSubscription(m.Profile)
	case "inspect":
		var doc map[string]any
		var body string
		if json.Unmarshal(m.Profile, &body) != nil || yaml.Unmarshal([]byte(body), &doc) != nil || doc == nil {
			return nil, errors.New("不是有效的Clash配置")
		}
		if doc["rules"] == nil && doc["proxies"] == nil && doc["proxy-providers"] == nil && doc["proxy-groups"] == nil {
			return nil, errors.New("配置缺少节点、代理组或规则")
		}
		raw, err := cfg.UnmarshalRawConfig([]byte(body))
		if err != nil {
			return nil, errors.New("配置字段类型无效")
		}
		for _, rule := range raw.Rule {
			if !strings.Contains(rule, ",") {
				return nil, errors.New("分流规则缺少目标策略")
			}
		}
		return true, nil
	case "start", "start-tun":
		if m.Op == "start-tun" {
			m.Takeover = "tun"
		}
		if e.running {
			return nil, errors.New("核心正在运行")
		}
		if m.Takeover != "system" && m.Takeover != "tun" && m.Takeover != "fixture" {
			return nil, errors.New("无效接管方式")
		}
		if m.Takeover == "tun" {
			if err := requireTunnelService(); err != nil {
				return nil, err
			}
		}
		if err := releaseWinInet(e.home); err != nil {
			return nil, err
		}
		req, err := decodeProfile(m.Profile)
		if err != nil {
			return nil, err
		}
		raw, order, err := composeProfile(e.home, req)
		if err != nil {
			return nil, err
		}
		port, err := localPort()
		if err != nil {
			return nil, err
		}
		raw.MixedPort = port
		raw.BindAddress = "127.0.0.1"
		raw.AllowLan = false
		succeed := false
		defer func() {
			if !succeed {
				e.close()
			}
		}()
		if m.Takeover != "fixture" {
			e.uplink, err = startUplinkMonitor()
			if m.Takeover == "tun" {
				if err != nil {
					return nil, errors.New("无法监视Windows网络接口")
				}
				if e.uplink.current == nil {
					return nil, errNoUplink
				}
				raw.Interface = e.uplink.current.Name
			}
		}
		config, err := cfg.ParseRawConfig(raw)
		if err != nil {
			return nil, explainConfigError(err)
		}
		for name, provider := range config.RuleProviders {
			if strings.HasPrefix(name, "roytools-") {
				if err := provider.Initial(); err != nil {
					return nil, errors.New("本地分流规则无法载入")
				}
			}
		}
		e.running = true
		e.order = order
		executor.ApplyConfig(config, true)
		// A competing process may claim the port between the probe and bind.
		// Retry just the listener before granting any network takeover.
		for attempt := 0; ; attempt++ {
			if listener.GetPorts().MixedPort == port {
				if err = checkMixed(port); err == nil {
					break
				}
			} else {
				err = errors.New("端口未绑定")
			}
			if attempt == 2 {
				return nil, fmt.Errorf("本地代理监听失败：%w", err)
			}
			port, err = localPort()
			if err != nil {
				return nil, err
			}
			listener.ReCreateMixed(port, tunnel.Tunnel)
		}
		e.systemPort = port
		for name, node := range req.GroupSelections {
			if p := tunnel.Proxies()[name]; p != nil {
				if g, ok := p.Adapter().(outboundgroup.SelectAble); ok {
					_ = g.Set(node)
				}
			}
		}
		if req.Mode == "music" {
			e.music, e.endpoint, err = newMusicListener()
			if err != nil {
				return nil, err
			}
		}
		if req.LANPort > 0 {
			e.lan, err = makeWindowsLANProxy(req.LANPort)
			if err != nil {
				return nil, err
			}
		}
		if m.Takeover == "system" {
			if err = acquireWinInet(e.home, port); err != nil {
				return nil, err
			}
		}
		if m.Takeover == "tun" {
			e.bridge, err = connectTunnel(port)
			if err != nil {
				return nil, err
			}
		}
		e.takeover = m.Takeover
		e.routing = newRoutingSession(req)
		succeed = true
		return e.status(), nil
	case "set-routing":
		if err := e.setRouting(m.Profile); err != nil {
			return nil, err
		}
		return e.status(), nil
	case "switch-takeover":
		if err := e.switchTakeover(m.Takeover, windowsTakeover); err != nil {
			return nil, err
		}
		return e.status(), nil
	case "status":
		if e.tunnelReleasePending {
			e.confirmTunnelRelease(activeRoyToolsAdapter)
		}
		if e.takeover == "tun" || e.takeover == "system" {
			e.refreshUplink(m.Resume)
		}
		switch e.takeover {
		case "system":
			if err := checkSystemProxy(e.systemPort); err != nil {
				return nil, err
			}
		case "tun":
			if err := e.checkTunnel(); err != nil {
				return nil, err
			}
		}
		return e.status(), nil
	case "connections":
		return statistic.DefaultManager.Snapshot(), nil
	case "restore-defaults":
		if !e.running || e.routing.mode != "default" {
			return nil, errors.New("请在默认模式下恢复服务商选择")
		}
		for _, p := range tunnel.Proxies() {
			if group, ok := p.Adapter().(interface{ ResetSelection() }); ok {
				group.ResetSelection()
			} else if auto, ok := p.Adapter().(outboundgroup.SelectAble); ok {
				auto.ForceSet("")
			}
		}
		return e.status(), nil
	case "select":
		p := tunnel.Proxies()[m.Group]
		if p == nil {
			return nil, errors.New("代理组不存在")
		}
		sel, ok := p.Adapter().(outboundgroup.SelectAble)
		if !ok {
			return nil, errors.New("此代理组自动选路")
		}
		if err := sel.Set(m.Node); err != nil {
			return nil, errors.New("节点不在此组内")
		}
		return e.status(), nil
	case "stop":
		return true, e.close()
	default:
		return nil, errors.New("未知代理操作")
	}
}
func (e *engine) latencyTarget(name, node string) C.Proxy {
	if name == "" {
		return tunnel.Proxies()[node]
	}
	if p := tunnel.Proxies()[name]; p != nil {
		if group, ok := p.Adapter().(outboundgroup.ProxyGroup); ok {
			for _, member := range group.Proxies() {
				if member.Name() == node {
					return member
				}
			}
		}
	}
	return nil
}

var (
	errProbeFailed  = errors.New("暂时无法读取代理状态")
	errProxyChanged = errors.New("Windows系统代理已被更改")
	errTunnelLost   = errors.New("RoyTools虚拟网卡未响应")
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "capabilities" {
		fmt.Println("switch-takeover-v1")
		fmt.Println("set-routing-v1")
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "service-state" {
		fmt.Println(serviceState())
		return
	}
	if len(os.Args) == 3 && os.Args[1] == "service" {
		runService(os.Args[2])
		return
	}
	if len(os.Args) != 3 || !slices.Contains([]string{"core", "recover", "recover-tun"}, os.Args[1]) {
		os.Exit(2)
	}
	home := os.Args[2]
	if !filepath.IsAbs(home) {
		os.Exit(2)
	}
	if err := os.MkdirAll(home, 0700); err != nil {
		os.Exit(1)
	}
	if strings.HasPrefix(os.Args[1], "recover") {
		if err := releaseWinInet(home); err != nil {
			os.Exit(1)
		}
		if os.Args[1] == "recover-tun" {
			active, err := activeRoyToolsAdapter()
			if err != nil {
				os.Exit(3)
			}
			if active {
				os.Exit(2)
			}
		}
		return
	}
	C.SetHomeDir(home)
	C.SetConfig(filepath.Join(home, "config.yaml"))
	// Keep protocol frames apart from third-party log output.
	// Mihomo's URI converter may include a rejected share link in warnings.
	mihomolog.SetLevel(mihomolog.SILENT)
	output := os.Stdout
	os.Stdout = os.Stderr
	e := &engine{home: home}
	defer e.close()
	reader := bufio.NewScanner(os.Stdin)
	reader.Buffer(make([]byte, 65536), 40<<20)
	enc := json.NewEncoder(output)
	var lock sync.Mutex
	send := func(id int, v any, err error) error {
		reply := map[string]any{"id": id, "value": v}
		if err != nil {
			reply["error"] = err.Error()
			switch err {
			case errNoUplink:
				reply["code"] = "NO_UPLINK"
			case errProbeFailed:
				reply["code"] = "PROBE_FAILED"
			case errProxyChanged:
				reply["code"] = "PROXY_CHANGED"
			case errTunnelLost:
				reply["code"] = "TUNNEL_LOST"
			}
		}
		lock.Lock()
		defer lock.Unlock()
		return enc.Encode(reply)
	}
	latencySlots := make(chan struct{}, 6)
	for reader.Scan() {
		var m message
		if err := json.Unmarshal(reader.Bytes(), &m); err != nil {
			break
		}
		if m.Op == "latency" {
			target := e.latencyTarget(m.Group, m.Node)
			if target == nil {
				send(m.ID, nil, errors.New("节点不可用"))
				continue
			}
			select {
			case latencySlots <- struct{}{}:
				go func(id int, p C.Proxy) {
					defer func() { <-latencySlots }()
					ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer cancel()
					n, err := p.URLTest(ctx, C.DefaultTestURL, nil)
					if err != nil {
						err = errors.New("测速超时或节点不可用")
					}
					send(id, n, err)
				}(m.ID, target)
			default:
				send(m.ID, nil, errors.New("正在测速的节点过多"))
			}
			continue
		}
		v, err := e.handle(m)
		if send(m.ID, v, err) != nil {
			break
		}
	}
}
