// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/metacubex/mihomo/adapter/inbound"
	coreauth "github.com/metacubex/mihomo/component/auth"
	cfg "github.com/metacubex/mihomo/config"
	la "github.com/metacubex/mihomo/listener/auth"
	lc "github.com/metacubex/mihomo/listener/config"
	proxyhttp "github.com/metacubex/mihomo/listener/http"
	"github.com/metacubex/mihomo/tunnel"
)

type routingSession struct {
	profileID, source, mode, version string
	lanPort                          int
	directory                        string
}

func newRoutingSession(req profileRequest) routingSession {
	return routingSession{profileID: req.ProfileID, source: req.SubscriptionYAML, lanPort: req.LANPort, mode: req.Mode, version: req.RulesVersion}
}

func (r *routingSession) releaseFiles() {
	if r.directory != "" {
		_ = os.RemoveAll(r.directory)
		r.directory = ""
	}
}

func newMusicListener() (*proxyhttp.Listener, *listenerState, error) {
	var key [24]byte
	if _, err := rand.Read(key[:]); err != nil {
		return nil, nil, err
	}
	endpoint := &listenerState{Host: "127.0.0.1", Username: "roytools", Password: hex.EncodeToString(key[:])}
	auth := coreauth.NewAuthenticator([]coreauth.AuthUser{{User: endpoint.Username, Pass: endpoint.Password}})
	l, err := proxyhttp.NewWithConfig(lc.AuthServer{Enable: true, Listen: "127.0.0.1:0", AuthStore: la.NewAuthStore(auth)}, inbound.NewListenConfig(), tunnel.Tunnel, inbound.WithInName(musicInbound))
	if err != nil {
		return nil, nil, err
	}
	_, p, _ := net.SplitHostPort(l.Address())
	endpoint.Port, _ = strconv.Atoi(p)
	return l, endpoint, nil
}

func (e *engine) setRouting(data json.RawMessage) error {
	if !e.running {
		return errors.New("请先连接代理")
	}
	req, err := decodeProfile(data)
	if err != nil {
		return errors.New("无法读取分流参数")
	}
	next := newRoutingSession(req)
	if next.profileID != e.routing.profileID || next.source != e.routing.source || next.lanPort != e.routing.lanPort {
		return errors.New("切换分流时不能替换当前订阅或监听端口")
	}
	// Isolate candidate files from active watchers, including same-version
	// repairs. Only the directory created by this session is ever removed.
	root := e.home
	if (req.Mode == "rule" || req.Mode == "ai") && len(req.Providers) > 0 {
		next.directory, err = os.MkdirTemp(e.home, "routing-")
		if err != nil {
			return errors.New("无法准备本地分流文件")
		}
		root = next.directory
		defer func() {
			if next.directory != "" {
				next.releaseFiles()
			}
		}()
	}
	raw, order, err := composeProfile(root, req)
	if err != nil {
		return errors.New("无法生成新分流规则，请检查配置或规则包")
	}
	local := make(map[string]map[string]any)
	for _, line := range raw.RoyToolsProxyRules {
		fields := strings.SplitN(line, ",", 3)
		if len(fields) != 3 || fields[0] != "RULE-SET" {
			continue
		}
		name := fields[1]
		if _, seen := local[name]; seen {
			continue
		}
		provider := raw.RuleProvider[name]
		relative, ok := provider["path"].(string)
		if !ok || next.directory == "" || !tunnel.IsRoyToolsProvider(name) || !filepath.IsLocal(relative) {
			return errors.New("内置分流文件无效")
		}
		provider["path"] = filepath.Join(next.directory, relative)
		local[name] = provider
	}
	music, endpoint := e.music, e.endpoint
	if req.Mode == "music" && music == nil {
		music, endpoint, err = newMusicListener()
		if err != nil {
			return errors.New("无法准备音乐代理入口")
		}
	}
	if err := cfg.ApplyRoyToolsRouting(raw.Mode, raw.RoyToolsProxyRules, local, raw.RoyToolsFallback, raw.RoyToolsForceGlobal); err != nil {
		if music != nil && music != e.music {
			music.Close()
		}
		return explainConfigError(err)
	}
	if req.Mode != "music" && music != nil {
		// Listener.Close stops accepts only. Already accepted streams continue.
		music.Close()
		music, endpoint = nil, nil
	}
	e.music, e.endpoint = music, endpoint
	e.routing.releaseFiles()
	e.routing, e.order = next, order
	next.directory = ""
	return nil
}
