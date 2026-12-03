// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
	coreauth "github.com/metacubex/mihomo/component/auth"
	cfg "github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/hub/executor"
	"github.com/metacubex/mihomo/listener"
	la "github.com/metacubex/mihomo/listener/auth"
	lc "github.com/metacubex/mihomo/listener/config"
	proxyhttp "github.com/metacubex/mihomo/listener/http"
	"github.com/metacubex/mihomo/listener/mixed"
	"github.com/metacubex/mihomo/tunnel"
	"github.com/metacubex/mihomo/tunnel/statistic"
	"golang.org/x/sys/windows"
	"gopkg.in/yaml.v3"
)

type message struct {
	ID                        int
	Op, Node, Group, Takeover string
	Profile                   json.RawMessage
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
	home       string
	running    bool
	order      routeSelection
	music      *proxyhttp.Listener
	endpoint   *listenerState
	lan        *lanProxy
	systemPort int
	bridge     net.Conn
	takeover   string
	uplink     string
}

func (e *engine) close() error {
	var tunErr error
	if e.bridge != nil {
		e.bridge.SetDeadline(time.Now().Add(8 * time.Second))
		_, writeErr := fmt.Fprintln(e.bridge, "stop")
		var ack string
		_, readErr := fmt.Fscanln(e.bridge, &ack)
		e.bridge.Close()
		e.bridge = nil
		if writeErr != nil || readErr != nil || ack != "stopped" {
			tunErr = errors.New("虚拟网卡尚未确认释放")
		}
	}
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
	return map[string]any{"groups": groups, "nodes": e.order.nodes, "globalChoices": globalChoices, "up": up, "down": down, "port": e.systemPort, "lanPort": lanPort, "musicProxy": e.endpoint}
}
func defaultInterface() (string, error) {
	var idx uint32
	if err := windows.GetBestInterfaceEx(&windows.SockaddrInet4{Addr: [4]byte{1, 1, 1, 1}}, &idx); err != nil {
		return "", err
	}
	nic, err := net.InterfaceByIndex(int(idx))
	if err != nil {
		return "", err
	}
	if isRoyToolsAdapter(nic.Name) {
		return "", errors.New("RoyTools虚拟网卡已被另一会话使用")
	}
	return nic.Name, nil
}
func localPort() (int, error) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port, nil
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
			switch serviceState() {
			case "installed":
				return nil, errors.New("RoyTools代理服务已停止，请在设置中选择「授权或修复」")
			case "ready":
			default:
				return nil, errors.New("无法使用RoyTools代理服务，请在设置中授权或修复")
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
		if m.Takeover == "tun" {
			nic, err := defaultInterface()
			if err != nil {
				return nil, err
			}
			raw.Interface = nic
			e.uplink = nic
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
		succeed := false
		defer func() {
			if !succeed {
				e.close()
			}
		}()
		if listener.GetPorts().MixedPort != port || checkMixed(port) != nil {
			return nil, errors.New("本地代理监听失败")
		}
		e.systemPort = port
		for name, node := range req.GroupSelections {
			if name == "GLOBAL" && req.Mode != "default" {
				continue
			}
			if p := tunnel.Proxies()[name]; p != nil {
				if g, ok := p.Adapter().(outboundgroup.SelectAble); ok {
					_ = g.Set(node)
				}
			}
		}
		if req.Mode == "music" {
			var key [24]byte
			if _, err = rand.Read(key[:]); err != nil {
				return nil, err
			}
			pass := hex.EncodeToString(key[:])
			user := "roytools"
			auth := coreauth.NewAuthenticator([]coreauth.AuthUser{{User: user, Pass: pass}})
			e.music, err = proxyhttp.NewWithConfig(lc.AuthServer{Enable: true, Listen: "127.0.0.1:0", AuthStore: la.NewAuthStore(auth)}, inbound.NewListenConfig(), tunnel.Tunnel, inbound.WithInName(musicInbound))
			if err != nil {
				return nil, err
			}
			_, p, _ := net.SplitHostPort(e.music.Address())
			num, _ := strconv.Atoi(p)
			e.endpoint = &listenerState{Host: "127.0.0.1", Port: num, Username: user, Password: pass}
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
		succeed = true
		return e.status(), nil
	case "status":
		switch e.takeover {
		case "system":
			active, err := readOptions()
			if err != nil || active.Flags&2 == 0 || active.Server != fmt.Sprintf("127.0.0.1:%d", e.systemPort) {
				return nil, errors.New("Windows系统代理已被更改")
			}
		case "tun":
			nic, err := net.InterfaceByName(e.uplink)
			if err != nil || nic.Flags&net.FlagUp == 0 {
				return nil, errors.New("原网络连接已断开，请重新连接代理")
			}
			e.bridge.SetDeadline(time.Now().Add(2 * time.Second))
			_, err = fmt.Fprintln(e.bridge, "status")
			var reply string
			if err == nil {
				_, err = fmt.Fscanln(e.bridge, &reply)
			}
			e.bridge.SetDeadline(time.Time{})
			if err != nil || reply != "ready" {
				return nil, errors.New("RoyTools虚拟网卡已断开")
			}
		}
		return e.status(), nil
	case "connections":
		return statistic.DefaultManager.Snapshot(), nil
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

func main() {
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
