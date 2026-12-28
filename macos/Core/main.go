package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/metacubex/mihomo/adapter/inbound"
	"github.com/metacubex/mihomo/component/dialer"
	"github.com/metacubex/mihomo/component/iface"
	"github.com/metacubex/mihomo/component/process"
	"github.com/metacubex/mihomo/component/resolver"
	"github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/hub/executor"
	"github.com/metacubex/mihomo/listener/auth"
	LC "github.com/metacubex/mihomo/listener/config"
	"github.com/metacubex/mihomo/listener/mixed"
	"github.com/metacubex/mihomo/listener/sing_tun"
	"github.com/metacubex/mihomo/listener/socks"
	"github.com/metacubex/mihomo/log"
	"github.com/metacubex/mihomo/tunnel"
	"github.com/metacubex/mihomo/tunnel/statistic"
	tun "github.com/metacubex/sing-tun"
	"github.com/miekg/dns"
	"github.com/sirupsen/logrus"
	"golang.org/x/net/route"
	"golang.org/x/sys/unix"
)

const maxConfigBytes = 32 << 20
const macProxyPort = 17897 // MacTUNServiceInfo.proxyPort
const bridgeProxyName = "RoyToolsCore"

type command struct {
	ID      uint64          `json:"id"`
	Kind    string          `json:"kind"`
	Payload json.RawMessage `json:"payload"`
}

type response struct {
	ID    uint64 `json:"id"`
	Reply reply  `json:"reply"`
}

type reply struct {
	OK                 bool               `json:"ok"`
	Message            string             `json:"message,omitempty"`
	Mode               string             `json:"mode,omitempty"`
	RulesVersion       string             `json:"rulesVersion,omitempty"`
	Uploaded           *int64             `json:"uploaded,omitempty"`
	Downloaded         *int64             `json:"downloaded,omitempty"`
	MusicProxyPort     int                `json:"musicProxyPort,omitempty"`
	MusicProxyUsername string             `json:"musicProxyUsername,omitempty"`
	MusicProxyPassword string             `json:"musicProxyPassword,omitempty"`
	LANProxyPort       int                `json:"lanProxyPort,omitempty"`
	SelectedGroup      string             `json:"selectedGroup,omitempty"`
	SelectedNode       string             `json:"selectedNode,omitempty"`
	Groups             *[]proxyGroupReply `json:"groups,omitempty"`
	ProxyNodes         []string           `json:"proxyNodes,omitempty"`
	GlobalChoices      []string           `json:"globalChoices,omitempty"`
	ProxyLatencies     []latency          `json:"proxyLatencies,omitempty"`
}

type proxyGroupReply struct {
	Name       string   `json:"name"`
	Nodes      []string `json:"nodes"`
	Selected   string   `json:"selected,omitempty"`
	Selectable bool     `json:"selectable"`
}

type latency struct {
	Node         string `json:"node"`
	Milliseconds *int32 `json:"milliseconds,omitempty"`
}

func main() {
	options := flag.NewFlagSet("RoyToolsMacCore", flag.ContinueOnError)
	options.SetOutput(io.Discard)
	configFile := options.String("config", "", "path to the proxy configuration")
	dataDir := options.String("data-dir", "", "Mihomo data directory")
	port := options.Int("port", 0, "loopback listener port, or zero for an assigned port")
	parentPipe := options.Bool("parent-pipe", false, "stop when the parent closes stdin")
	useTun := options.Bool("tun", false, "create a macOS TUN interface and routes")
	if err := options.Parse(os.Args[1:]); err != nil || options.NArg() != 0 || (*configFile == "") != *useTun || *dataDir == "" || *port < 0 || *port > 65535 {
		fmt.Fprintln(os.Stderr, "RoyToolsMacCore: invalid startup options")
		os.Exit(2)
	}

	if err := run(*configFile, *dataDir, *port, *parentPipe, *useTun); err != nil {
		fmt.Fprintln(os.Stderr, "RoyToolsMacCore:", err)
		os.Exit(1)
	}
}

func run(configFile, dataDir string, port int, parentPipe, useTun bool) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	home, err := filepath.Abs(dataDir)
	if err != nil {
		return errors.New("could not prepare the core data directory")
	}
	if useTun {
		if os.Geteuid() != 0 || !parentPipe || port != macProxyPort || configFile != "" {
			return errors.New("TUN requires the privileged RoyTools service and its control pipe")
		}
		if !privateTunSession(home) {
			return errors.New("TUN requires a private, root-owned session directory")
		}
	} else if err := os.MkdirAll(home, 0700); err != nil {
		return errors.New("could not prepare the core data directory")
	}
	machine.home = home
	C.SetHomeDir(home)
	C.SetConfig(filepath.Join(home, "config.yaml"))
	logrus.SetOutput(os.Stderr)
	log.SetLevel(log.SILENT)

	if useTun {
		return runTunBridge(ctx)
	}
	// The DNS override belongs to the other process. Never feed it back into
	// a subscription that selects the system resolver.
	resolver.AddSystemDnsBlacklist(dns4.Addr().String(), dns6.Addr().String())
	startup, err := readProfile(configFile)
	if err != nil {
		return err
	}

	active, err := reloadProfile(startup)
	if err != nil {
		return err
	}
	defer stopCore()
	if ctx.Err() != nil {
		return nil
	}

	listen := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	proxy, err := mixed.NewWithConfig(LC.AuthServer{
		Enable:    true,
		Listen:    listen,
		AuthStore: auth.Nil,
	}, inbound.NewListenConfig(), macCoreTunnel{tunnel.Tunnel}, inbound.WithInName("DEFAULT-MIXED"))
	if err != nil {
		return errors.New("could not open the loopback proxy listener")
	}
	defer proxy.Close()

	_, boundPort, err := net.SplitHostPort(proxy.Address())
	if err != nil {
		return errors.New("could not determine the proxy listener port")
	}
	udp, err := socks.NewUDP(proxy.Address(), tunnel.Tunnel, inbound.WithInName("DEFAULT-MIXED"))
	if err != nil {
		return errors.New("could not open the loopback proxy UDP listener")
	}
	defer udp.Close()
	if _, err = fmt.Printf("ROYTOOLS_PROXY_PORT=%s\n", boundPort); err != nil {
		return errors.New("could not report the proxy listener port")
	}
	if parentPipe {
		return serve(ctx, os.Stdin, os.Stdout, active)
	}
	<-ctx.Done()
	return nil
}

func macTunOptions() LC.Tun {
	return LC.Tun{
		Enable:                true,
		Stack:                 C.TunGvisor,
		AutoRoute:             true,
		DisableICMPForwarding: true,
		MTU:                   1500,
		Inet4Address:          []netip.Prefix{ipv4},
		Inet6Address:          []netip.Prefix{ipv6},
		DNSHijack:             []string{"any:53"}, // the listener handles TCP and UDP
	}
}

func privateTunSession(home string) bool {
	info, err := os.Lstat(home)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0o077 != 0 {
		return false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == 0
}

// Keep DNS and the fake-IP map with the user's rules. Both TCP and UDP DNS
// queries from sing-tun travel as DNS-over-TCP on the existing SOCKS listener.
// The bridge itself never resolves destinations or reads a subscription.
type macCoreTunnel struct{ C.Tunnel }

func (t macCoreTunnel) HandleTCPConn(conn net.Conn, meta *C.Metadata) {
	if meta.Type == C.SOCKS5 && meta.AddrPort() == dns4 {
		_ = resolver.RelayDnsConn(context.Background(), conn, resolver.DefaultDnsReadTimeout)
		return
	}
	t.Tunnel.HandleTCPConn(conn, meta)
}

type bridgeDNS struct{ core C.Proxy }

func (d bridgeDNS) ServeMsg(ctx context.Context, query *dns.Msg) (*dns.Msg, error) {
	conn, err := d.core.DialContext(ctx, &C.Metadata{NetWork: C.TCP, DstIP: dns4.Addr(), DstPort: dns4.Port()})
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	client := dns.Client{Net: "tcp", Timeout: resolver.DefaultDnsRelayTimeout}
	msg, _, err := client.ExchangeWithConnContext(ctx, query, &dns.Conn{Conn: conn})
	return msg, err
}

func startBridgeCore(port int) error {
	raw := config.DefaultRawConfig()
	raw.LogLevel = log.SILENT
	raw.FindProcessMode = process.FindProcessOff
	raw.Proxy = []map[string]any{{
		"name": bridgeProxyName, "type": "socks5",
		"server": "127.0.0.1", "port": port, "udp": true,
	}}
	raw.Rule = []string{"MATCH," + bridgeProxyName}
	cfg, err := config.ParseRawConfig(raw)
	if err != nil {
		return errors.New("could not initialize the TUN relay")
	}
	executor.ApplyConfig(cfg, true)
	resolver.DefaultService = bridgeDNS{core: cfg.Proxies[bridgeProxyName]}
	return nil
}

func runTunBridge(ctx context.Context) error {
	if err := startBridgeCore(macProxyPort); err != nil {
		return err
	}
	defer stopCore()

	// A closed parent pipe must release routes, including when the client dies.
	parentClosed := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		close(parentClosed)
	}()
	listener, err := sing_tun.New(macTunOptions(), tunnel.Tunnel)
	if err != nil {
		return fmt.Errorf("could not start the macOS TUN interface: %w", err)
	}
	defer listener.Close()
	if _, err = fmt.Printf("ROYTOOLS_TUN_INTERFACE=%s\nROYTOOLS_TUN=on\n", listener.Config().Device); err != nil {
		return errors.New("could not report the macOS TUN interface")
	}
	select {
	case <-ctx.Done():
	case <-parentClosed:
	}
	return nil
}

func readProfile(path string) ([]byte, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, errors.New("could not open the proxy configuration")
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, maxConfigBytes+1))
	if err != nil || len(data) == 0 || len(data) > maxConfigBytes {
		return nil, errors.New("could not read the proxy configuration or its size is invalid")
	}
	var format struct {
		SubscriptionYAML *string `json:"subscriptionYAML"`
	}
	if json.Unmarshal(data, &format) == nil && format.SubscriptionYAML != nil {
		return data, nil
	}
	// The command-line entry point also accepts the original YAML format.
	return json.Marshal(profileRequest{Mode: "default", SubscriptionYAML: string(data)})
}

func restrictMacProfile(raw *config.RawConfig) error {
	// The shared profile removes subscription-owned listeners and API controllers.
	// An unsandboxed Mac helper must also retain these host-specific restrictions.
	raw.BindAddress = "127.0.0.1"
	// A full profile replacement must not undo the binding while routes live.
	raw.Interface = dialer.DefaultInterface.Load()
	raw.NTP.WriteToSystem = false
	raw.TLS = config.RawTLS{}
	raw.ExternalUIURL = ""
	raw.GeoAutoUpdate = false
	if os.Geteuid() != 0 {
		return nil
	}
	// Use the engine's cache names for downloads, avoiding collisions with staged files.
	// File providers (including RoyTools' versioned rules) can only read session files.
	for _, providers := range []map[string]map[string]any{raw.ProxyProvider, raw.RuleProvider} {
		for _, provider := range providers {
			switch provider["type"] {
			case "http":
				delete(provider, "path")
			case "file":
				path, ok := provider["path"].(string)
				relative, err := filepath.Rel(machine.home, C.Path.Resolve(path))
				if !ok || path == "" || err != nil || relative == "." || !filepath.IsLocal(relative) {
					return errors.New("TUN file providers must use paths inside the session directory")
				}
			}
		}
	}
	return nil
}

func reloadProfile(input []byte) (profileRequest, error) {
	active, err := decodeProfile(input)
	if err != nil {
		return profileRequest{}, err
	}
	machine.Lock()
	defer machine.Unlock()
	if err := applyProfile(input); err != nil {
		return profileRequest{}, err
	}
	return active, nil
}

// Record loss of the route separately from the retained socket binding. A
// reconnect on the same device, or a new lease, still invalidates DNS.
type uplink struct {
	name      string
	index     int
	gateway   netip.Addr
	addresses string
}

// Inspect the default gateway, never a destination lookup, since the latter
// would select the TUN itself. A Mac can also have an IPv6-only uplink.
func physicalUplink() uplink {
	rib, err := route.FetchRIB(unix.AF_UNSPEC, route.RIBTypeRoute, 0)
	if err != nil {
		return uplink{}
	}
	routes, err := route.ParseRIB(route.RIBTypeRoute, rib)
	if err != nil {
		return uplink{}
	}
	const required = unix.RTF_UP | unix.RTF_GATEWAY
	const rejected = unix.RTF_REJECT | unix.RTF_BLACKHOLE | unix.RTF_IFSCOPE
	for _, message := range routes {
		r, ok := message.(*route.RouteMessage)
		if !ok || r.Flags&required != required || r.Flags&rejected != 0 || len(r.Addrs) <= unix.RTAX_NETMASK {
			continue
		}
		if !routeIP(r.Addrs[unix.RTAX_DST]).IsUnspecified() || !routeIP(r.Addrs[unix.RTAX_NETMASK]).IsUnspecified() {
			continue
		}
		nic, err := net.InterfaceByIndex(r.Index)
		if err != nil || nic.Flags&net.FlagUp == 0 || nic.Flags&net.FlagLoopback != 0 || strings.HasPrefix(nic.Name, "utun") {
			continue
		}
		addresses, err := nic.Addrs()
		if err == nil && len(addresses) > 0 {
			return uplink{name: nic.Name, index: r.Index, gateway: routeIP(r.Addrs[unix.RTAX_GATEWAY]), addresses: fmt.Sprint(addresses)}
		}
	}
	return uplink{}
}

func routeIP(addr route.Addr) netip.Addr {
	switch a := addr.(type) {
	case *route.Inet4Addr:
		return netip.AddrFrom4(a.IP)
	case *route.Inet6Addr:
		return netip.AddrFrom16(a.IP)
	}
	return netip.Addr{}
}

// Only new outbound sockets use the updated binding. Never clear it
// during an outage: a subsequent unbound dial could reenter the TUN.
func (current *uplink) update(next uplink, force bool) {
	if !force && *current == next {
		return
	}
	*current = next
	if next.name != "" {
		dialer.DefaultInterface.Store(next.name)
	}
	iface.FlushCache()
	resolver.ResetConnection()
	resolver.ClearCache()
}

func serve(ctx context.Context, input io.Reader, output io.Writer, active profileRequest) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	// NWPathMonitor in the app may only see the virtual path. Watch changes
	// to the actual routes as well, coalescing the burst on each handover.
	changed := make(chan struct{}, 1)
	if network, err := tun.NewNetworkUpdateMonitor(log.SingLogger); err == nil {
		defer network.Close()
		network.RegisterCallback(func() {
			select {
			case changed <- struct{}{}:
			default:
			}
		})
		_ = network.Start()
	}
	settle := time.NewTimer(time.Second)
	settle.Stop()
	defer settle.Stop()

	lines := make(chan string)
	readError := make(chan error, 1)
	go func() {
		defer close(lines)
		scanner := bufio.NewScanner(input)
		scanner.Buffer(make([]byte, 64<<10), maxConfigBytes+4096)
		for scanner.Scan() {
			select {
			case lines <- scanner.Text():
			case <-ctx.Done():
				return
			}
		}
		readError <- scanner.Err()
	}()
	var current uplink
	// A batch can take eight seconds. Do not hold up one-second traffic
	// samples, transport changes or route notifications while it runs.
	const maxBatches = 3
	latencies := make(chan response, maxBatches)
	pending := 0
	encoder := json.NewEncoder(output)
	for {
		var result response
		select {
		case <-ctx.Done():
			return nil
		case result = <-latencies:
			pending--
		case <-changed:
			settle.Reset(300 * time.Millisecond)
			continue
		case <-settle.C:
			if dialer.DefaultInterface.Load() != "" {
				current.update(physicalUplink(), false)
			}
			continue
		case line, open := <-lines:
			if !open {
				if ctx.Err() == nil && <-readError != nil {
					return errors.New("could not read the parent command pipe")
				}
				return nil
			}
			var request command
			if json.Unmarshal([]byte(line), &request) != nil {
				return errors.New("invalid parent command")
			}
			result.ID = request.ID
			if request.Kind == "latencies" {
				if pending < maxBatches {
					pending++
					go func() {
						latencies <- response{ID: request.ID, Reply: latencyReply(ctx, request.Payload)}
					}()
					continue
				}
				result.Reply = reply{Message: "正在测速，请稍后重试。"}
			} else {
				result.Reply = runCommand(ctx, request, &active, &current)
			}
		}
		if err := encoder.Encode(result); err != nil {
			return errors.New("could not write the parent reply")
		}
	}
}

func runCommand(ctx context.Context, request command, active *profileRequest, current *uplink) reply {
	switch request.Kind {
	case "prepareTun":
		next := physicalUplink()
		if next.name == "" && dialer.DefaultInterface.Load() == "" {
			return reply{Message: "暂时没有可用的网络接口，无法开启TUN。"}
		}
		current.update(next, true)
		return reply{OK: true}
	case "releaseTun":
		dialer.DefaultInterface.Store("")
		current.update(uplink{}, true)
		return reply{OK: true}
	case "networkChanged":
		var next uplink
		if dialer.DefaultInterface.Load() != "" {
			next = physicalUplink()
		}
		current.update(next, true)
		return reply{OK: true}
	case "status":
		return currentStatus(*active, true)
	case "counters":
		return currentStatus(*active, false)
	case "reload":
		profile, err := reloadProfile(request.Payload)
		if err != nil {
			return reply{Message: "Mihomo无法加载代理配置，请检查规则、节点或端口。"}
		}
		*active = profile
		return currentStatus(*active, true)
	default:
		return reply{Message: "无法识别代理核心指令。"}
	}
}

func currentStatus(active profileRequest, details bool) reply {
	uploaded, downloaded := statistic.ProxyPayloadTotal()
	result := reply{OK: true, Mode: active.Mode, RulesVersion: active.RulesVersion, Uploaded: &uploaded, Downloaded: &downloaded}
	if !details {
		return result
	}
	var state engineState
	if json.Unmarshal(engineStatus(), &state) != nil {
		return reply{Message: "无法读取代理核心状态。"}
	}
	groups := make([]proxyGroupReply, 0, len(state.Groups))
	for _, group := range state.Groups {
		groups = append(groups, proxyGroupReply{Name: group.Name, Nodes: group.Nodes, Selected: group.Current, Selectable: group.Selectable})
	}
	result.Groups = &groups
	result.SelectedGroup = state.SelectedGroup
	result.SelectedNode = state.SelectedNode
	result.ProxyNodes = state.ProxyNodes
	result.GlobalChoices = state.GlobalChoices
	if state.MusicProxy != nil {
		result.MusicProxyPort = state.MusicProxy.Port
		result.MusicProxyUsername = state.MusicProxy.Username
		result.MusicProxyPassword = state.MusicProxy.Password
	}
	if state.LANProxy != nil {
		result.LANProxyPort = state.LANProxy.Port
	}
	return result
}

func latencyReply(ctx context.Context, payload json.RawMessage) reply {
	var request proxyLatencyRequest
	if len(payload) > 64<<10 || json.Unmarshal(payload, &request) != nil ||
		len(request.Nodes) == 0 || len(request.Nodes) > latencyBatchSize {
		return reply{Message: "测速请求无效。"}
	}
	results := make([]int32, len(request.Nodes))
	if measureProxyLatencies(ctx, payload, results) != len(results) {
		return reply{Message: "无法测试所选代理节点。"}
	}
	latencies := make([]latency, len(results))
	for index, delay := range results {
		latencies[index].Node = request.Nodes[index]
		if delay >= 0 {
			latencies[index].Milliseconds = &results[index]
		}
	}
	return reply{OK: true, ProxyLatencies: latencies}
}
