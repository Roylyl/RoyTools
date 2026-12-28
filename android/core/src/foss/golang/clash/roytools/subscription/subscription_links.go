// SPDX-License-Identifier: GPL-3.0-only
package subscription

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/metacubex/mihomo/common/convert"
)

func stringField(m map[string]any, key string) string {
	switch v := m[key].(type) {
	case string:
		return strings.TrimSpace(v)
	case int, int64, uint64, float64:
		return fmt.Sprint(v)
	}
	return ""
}

func validPort(text string) bool {
	n, err := strconv.ParseUint(text, 10, 16)
	return err == nil && n != 0
}

func validPorts(text string) bool {
	for _, item := range strings.Split(text, ",") {
		first, last, pair := strings.Cut(strings.ReplaceAll(item, ":", "-"), "-")
		if !validPort(first) || (pair && !validPort(last)) {
			return false
		}
		if pair {
			a, _ := strconv.Atoi(first)
			b, _ := strconv.Atoi(last)
			if b < a {
				return false
			}
		}
	}
	return true
}

// Avoid adapter constructors here: some of them initialize network clients.
func validNode(node map[string]any) bool {
	kind := stringField(node, "type")
	host := stringField(node, "server")
	switch kind {
	case "direct", "reject", "dns", "rematch":
		return true
	case "wireguard":
		if peers, ok := node["peers"].([]any); ok && len(peers) > 0 {
			return true
		}
	case "tailscale", "zerotier", "openvpn":
		return len(node) > 2
	case "ss", "ssr", "socks5", "http", "vmess", "vless", "snell", "trojan", "hysteria", "hysteria2", "tuic", "shadowquic", "gost-relay", "ssh", "mieru", "anytls", "sudoku", "masque", "trusttunnel":
	default:
		return false
	}
	if host == "" || len(host) > 1024 || strings.ContainsAny(host, "/\\@?# \t\r\n\x00") {
		return false
	}
	if strings.Contains(host, ":") {
		if _, err := netip.ParseAddr(strings.Trim(host, "[]")); err != nil {
			return false
		}
	}
	if !validPort(stringField(node, "port")) {
		switch kind {
		case "hysteria", "hysteria2":
			if !validPorts(stringField(node, "ports")) {
				return false
			}
		case "mieru":
			if !validPorts(stringField(node, "port-range")) {
				return false
			}
		default:
			return false
		}
	}
	switch kind {
	case "ss", "ssr":
		return stringField(node, "cipher") != "" && stringField(node, "password") != ""
	case "vmess", "vless":
		return stringField(node, "uuid") != ""
	case "trojan", "anytls":
		return stringField(node, "password") != ""
	case "tuic":
		return stringField(node, "token") != "" || (stringField(node, "uuid") != "" && stringField(node, "password") != "")
	case "mieru":
		return stringField(node, "username") != "" && stringField(node, "password") != "" && stringField(node, "transport") != ""
	}
	return true
}

func looksLikeLinkList(text string) bool {
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") || strings.HasPrefix(line, "//") {
			continue
		}
		if strings.HasPrefix(line, "<") || strings.HasPrefix(line, "{") || strings.HasPrefix(line, "[") || strings.HasPrefix(line, "-") {
			return false
		}
		prefix, _, link := strings.Cut(line, "://")
		if link && !strings.ContainsAny(prefix, " \t:") {
			return true
		}
		if strings.Contains(line, ":") {
			return false
		}
	}
	return false
}

func (r *Result) fromLinks(text string) error {
	items := make([]any, 0)
	for _, raw := range strings.Split(strings.ReplaceAll(text, "\r", "\n"), "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") || strings.HasPrefix(line, "//") {
			continue
		}
		if strings.HasPrefix(line, "<") {
			return errSubscription
		}
		if len(items) >= MaxNodes {
			return errSubscriptionSize
		}
		items = append(items, line)
	}
	r.Format = "节点链接"
	return r.fromNodes(items, nil)
}

// Normalize only the transport envelope. The existing Mihomo implementation
// remains responsible for protocol-specific fields, Reality, WS, gRPC, etc.
func prepareLink(scheme, body string) (string, *url.URL) {
	switch scheme {
	case "hy":
		scheme = "hysteria"
	case "mieru":
		scheme = "mierus"
	case "hysteria", "hysteria2", "hy2", "hy2+realm", "hysteria2+realm", "tuic", "trojan", "vless", "vmess", "ss", "ssr", "socks", "socks5", "socks5h", "http", "https", "anytls", "mierus":
	default:
		return "", nil
	}
	link := scheme + "://" + body
	if scheme == "hysteria2" || scheme == "hy2" || strings.HasSuffix(scheme, "+realm") {
		// Port-hopping authorities are intentionally not ordinary URLs.
		return link, nil
	}
	base, fragment, _ := strings.Cut(body, "#")
	payload, query, _ := strings.Cut(base, "?")
	if scheme == "ss" || scheme == "ssr" || scheme == "vmess" || scheme == "vless" {
		if decoded, err := convert.TryDecodeBase64(payload); err == nil && utf8.Valid(decoded) {
			switch {
			case scheme == "ssr":
				if !strings.Contains(string(decoded), "/?") {
					decoded = append(decoded, '/', '?')
				}
				return "ssr://" + base64.RawURLEncoding.EncodeToString(decoded), nil
			case scheme == "vmess" && json.Valid(decoded):
				var data map[string]any
				if json.Unmarshal(decoded, &data) != nil || data == nil {
					return "", nil
				}
				if stringField(data, "ps") == "" {
					data["ps"], _ = url.PathUnescape(fragment)
				}
				encoded, _ := json.Marshal(data)
				return "vmess://" + base64.RawStdEncoding.EncodeToString(encoded), nil
			case strings.Contains(string(decoded), "@"):
				link = scheme + "://" + string(decoded)
				if query != "" {
					link += "?" + query
				}
				if fragment != "" {
					link += "#" + fragment
				}
			default:
				return "", nil
			}
		}
	}
	// In legacy SIP002 userinfo a standard Base64 slash is data, not a path.
	if scheme == "ss" {
		if user, authority, ok := strings.Cut(body, "@"); ok && strings.Contains(user, "/") {
			if raw, err := convert.TryDecodeBase64(user); err == nil {
				link = "ss://" + base64.RawURLEncoding.EncodeToString(raw) + "@" + authority
			}
		}
	}
	u, err := url.Parse(link)
	if err != nil || u.Hostname() == "" || (scheme != "mierus" && !validPort(u.Port())) {
		return "", nil
	}
	q := u.Query()
	if u.Fragment == "" {
		u.Fragment = q.Get("remarks")
	}
	switch scheme {
	case "mierus":
		if len(q["port"]) > 128 || len(q["protocol"]) > 128 {
			return "", nil
		}
	case "http", "https", "socks", "socks5", "socks5h":
		if u.Path != "" && u.Path != "/" {
			return "", nil
		}
		if (scheme == "http" || scheme == "https") && u.User == nil && u.RawQuery != "" && u.Fragment == "" {
			return "", nil
		}
	case "ss":
		if _, ok := u.User.Password(); !ok {
			decoded, err := convert.TryDecodeBase64(u.User.Username())
			method, pass, ok := strings.Cut(string(decoded), ":")
			if err != nil || !ok || !utf8.Valid(decoded) {
				return "", nil
			}
			u.User = url.UserPassword(method, pass)
		}
	case "vmess", "vless":
		if u.User.Username() == "" {
			return "", nil
		}
		if scheme == "vmess" {
			if id, ok := u.User.Password(); ok {
				q.Set("encryption", u.User.Username())
				u.User = url.User(id)
			}
			if q.Get("obfs") == "websocket" {
				q.Set("type", "ws")
			}
			if q.Get("tls") == "1" {
				q.Set("security", "tls")
			}
			if q.Get("sni") == "" && q.Get("peer") != "" {
				q.Set("sni", q.Get("peer"))
			}
		}
		// Avoid passing a malformed early-data size to the upstream warning
		// path, which includes the original URI in its log event.
		if early := q.Get("ed"); early != "" {
			if _, err := strconv.Atoi(early); err != nil {
				return "", nil
			}
		}
	case "trojan":
		if q.Get("sni") == "" && q.Get("peer") != "" {
			q.Set("sni", q.Get("peer"))
		}
		if q.Get("allowInsecure") == "" && q.Get("insecure") != "" {
			q.Set("allowInsecure", q.Get("insecure"))
		}
	}
	u.RawQuery = q.Encode()
	return u.String(), u
}

func convertLink(line string) (nodes []map[string]any) {
	defer func() {
		if recover() != nil {
			nodes = nil
		}
	}()
	if len(line) > maxNodeLink || strings.ContainsAny(line, "\r\n\x00") {
		return nil
	}
	scheme, body, ok := strings.Cut(line, "://")
	if !ok || len(body) == 0 {
		return nil
	}
	link, u := prepareLink(strings.ToLower(scheme), body)
	if link == "" {
		return nil
	}
	converted, err := convert.ConvertsV2Ray([]byte(link))
	if err != nil {
		return nil
	}
	for _, node := range converted {
		switch node["type"] {
		case "ss":
			if convert.VerifyMethod(stringField(node, "cipher"), stringField(node, "password")) != nil {
				continue
			}
		case "http", "socks5":
			// Upstream defaults HTTP transport links to insecure TLS. Only
			// honor an explicit opt-out in the user's link.
			node["skip-cert-verify"], _ = strconv.ParseBool(u.Query().Get("insecure"))
			if pass, exists := u.User.Password(); exists {
				node["username"], node["password"] = u.User.Username(), pass
			} else if data, err := convert.TryDecodeBase64(u.User.Username()); err == nil && utf8.Valid(data) {
				if user, pass, ok := strings.Cut(string(data), ":"); ok {
					node["username"], node["password"] = user, pass
				}
			}
		case "hysteria2":
			if node["realm-opts"] == nil {
				if decoded, err := url.PathUnescape(stringField(node, "password")); err == nil {
					node["password"] = decoded
				}
			}
			if ports := stringField(node, "ports"); ports != "" && !validPorts(ports) {
				continue
			}
		case "trojan":
			if _, ok := u.User.Password(); ok {
				node["password"], _ = url.PathUnescape(u.User.String())
			}
			if opts, ok := node["ws-opts"].(map[string]any); ok && u.Query().Get("host") != "" {
				opts["headers"].(map[string]any)["Host"] = u.Query().Get("host")
			}
		}
		if validNode(node) {
			nodes = append(nodes, node)
		}
	}
	return nodes
}
