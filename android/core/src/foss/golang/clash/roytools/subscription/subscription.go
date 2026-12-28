// SPDX-License-Identifier: GPL-3.0-only
package subscription

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/metacubex/mihomo/common/convert"
	cfg "github.com/metacubex/mihomo/config"
	rule "github.com/metacubex/mihomo/rules/common"
	"gopkg.in/yaml.v3"
)

const (
	MaxBytes    = 12 << 20
	MaxNodes    = 10000
	maxNodeLink = 64 << 10
)

var (
	errSubscription     = errors.New("无法识别订阅，请检查链接或配置格式")
	errSubscriptionSize = errors.New("订阅内容过大或过于复杂")
	errNoNodes          = errors.New("订阅中没有可用节点或有效分流规则")
)

type Result struct {
	Body      string `json:"body"`
	Format    string `json:"format"`
	NodeCount int    `json:"nodeCount"`
	Skipped   int    `json:"skipped"`
}

// Import is an offline operation. Parse only data structures here: creating a
// runtime config may initialize providers, fetch GeoData or load external files.
func Normalize(body string) (result *Result, err error) {
	defer func() {
		if recover() != nil {
			result, err = nil, errSubscription
		}
	}()
	if !utf8.ValidString(body) {
		return nil, errSubscription
	}
	if len(body) > MaxBytes {
		return nil, errSubscriptionSize
	}
	text := cleanSubscription(body)
	prefix := ""
	if !strings.ContainsAny(text, ":{[") {
		compact := strings.NewReplacer(" ", "", "\t", "", "\r", "", "\n", "").Replace(text)
		if data, decodeErr := convert.TryDecodeBase64(compact); decodeErr == nil && utf8.Valid(data) {
			body = string(data)
			text = cleanSubscription(body)
			prefix = "Base64"
		}
	}
	if text == "" || strings.ContainsRune(text, 0) || strings.HasPrefix(text, "<") || strings.Contains(text, "\ufffd") {
		return nil, errSubscription
	}
	result = &Result{Body: body}
	if looksLikeLinkList(text) {
		if err = result.fromLinks(text); err != nil {
			return nil, err
		}
	} else {
		value, parseErr := subscriptionDocument(strings.TrimPrefix(body, "\ufeff"))
		if parseErr != nil {
			return nil, parseErr
		}
		if nodes, format, skipped, matched := convertJSON(value); matched {
			result.Skipped = skipped
			err = result.fromNodes(nodes, nil)
			result.Format = format
		} else {
			switch doc := value.(type) {
			case map[string]any:
				err = result.fromMapping(doc)
			case []any:
				err = result.fromNodes(doc, nil)
			default:
				err = errSubscription
			}
		}
		if err != nil {
			return nil, err
		}
	}
	if len(result.Body) > MaxBytes {
		return nil, errSubscriptionSize
	}
	raw, parseErr := cfg.UnmarshalRawConfig([]byte(result.Body))
	if parseErr != nil {
		return nil, errSubscription
	}
	names := map[string]bool{"GLOBAL": true}
	for _, nodes := range [][]map[string]any{raw.Proxy, raw.ProxyGroup} {
		for _, node := range nodes {
			names[stringField(node, "name")] = true
		}
	}
	for _, line := range raw.Rule {
		kind, payload, target, _ := rule.ParseRulePayload(line, true)
		if target == "" || kind == "" || (kind != "MATCH" && payload == "") {
			return nil, errSubscription
		}
		if kind == "SUB-RULE" {
			if _, ok := raw.SubRules[target]; !ok {
				return nil, errSubscription
			}
		} else if !names[target] && !builtinTarget(target) {
			return nil, errSubscription
		}
		if kind == "RULE-SET" && raw.RuleProvider[payload] == nil {
			return nil, errSubscription
		}
	}
	result.Format = prefix + result.Format
	return result, nil
}

func cleanSubscription(text string) string {
	return strings.TrimSpace(strings.TrimPrefix(text, "\ufeff"))
}

func subscriptionDocument(text string) (any, error) {
	decoder := yaml.NewDecoder(strings.NewReader(text))
	var doc, extra yaml.Node
	if decoder.Decode(&doc) != nil || decoder.Decode(&extra) != io.EOF {
		return nil, errSubscription
	}
	// Bound expanded aliases too, before decoding into maps or re-encoding YAML.
	budget, items := 2*MaxBytes, 500000
	var visit func(*yaml.Node, int) bool
	visit = func(n *yaml.Node, depth int) bool {
		if n == nil || depth > 64 || items <= 0 || budget < len(n.Value) {
			return false
		}
		items--
		budget -= len(n.Value)
		if n.Kind == yaml.MappingNode && len(n.Content) > 2*MaxNodes {
			return false
		}
		if n.Kind == yaml.AliasNode {
			return visit(n.Alias, depth+1)
		}
		for _, child := range n.Content {
			if !visit(child, depth+1) {
				return false
			}
		}
		return true
	}
	if !visit(&doc, 0) {
		return nil, errSubscriptionSize
	}
	var decoded any
	if doc.Decode(&decoded) != nil {
		return nil, errSubscription
	}
	return decoded, nil
}

func (r *Result) fromMapping(doc map[string]any) error {
	r.Format = "Clash YAML"
	if json.Valid([]byte(r.Body)) {
		r.Format = "Clash JSON"
	}
	proxies, _ := doc["proxies"].([]any)
	groups, _ := doc["proxy-groups"].([]any)
	rules, _ := doc["rules"].([]any)
	providers, _ := doc["proxy-providers"].(map[string]any)
	if (doc["proxies"] != nil && proxies == nil) || (doc["proxy-groups"] != nil && groups == nil) ||
		(doc["rules"] != nil && rules == nil) || (doc["proxy-providers"] != nil && providers == nil) {
		return errSubscription
	}
	if len(proxies)+len(groups)+len(providers) > MaxNodes {
		return errSubscriptionSize
	}
	if len(proxies)+len(groups)+len(providers)+len(rules) == 0 {
		if servers, ok := doc["servers"].([]any); ok {
			return r.fromNodes(servers, nil)
		}
		if doc["server"] != nil {
			return r.fromNodes([]any{doc}, nil)
		}
		return errNoNodes
	}
	mode := strings.ToLower(stringField(doc, "mode"))
	if mode != "" && mode != "rule" && mode != "direct" && mode != "global" {
		return errSubscription
	}
	for name, v := range providers {
		provider, _ := v.(map[string]any)
		if strings.TrimSpace(name) == "" {
			return errSubscription
		}
		switch stringField(provider, "type") {
		case "http":
			u, err := url.Parse(stringField(provider, "url"))
			if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
				return errSubscription
			}
		case "file":
			if stringField(provider, "path") == "" {
				return errSubscription
			}
		case "inline":
			payload, _ := provider["payload"].([]any)
			if len(payload) == 0 {
				return errNoNodes
			}
			for _, item := range payload {
				node, _ := item.(map[string]any)
				if !validNode(node) || stringField(node, "name") == "" {
					return errSubscription
				}
				r.NodeCount++
			}
			if r.NodeCount+len(proxies) > MaxNodes {
				return errSubscriptionSize
			}
		default:
			return errSubscription
		}
	}
	if len(proxies) == 0 && len(providers) > 0 {
		r.Format = "节点提供者"
	}
	// A provider fragment has no routing policy. Never replace a subscription's
	// explicit groups, rules or direct/global mode with our generated selector.
	if len(groups) == 0 && len(rules) == 0 && mode != "direct" && mode != "global" {
		return r.fromNodes(proxies, doc)
	}
	names := make(map[string]bool)
	for _, v := range proxies {
		node, _ := v.(map[string]any)
		name := stringField(node, "name")
		if name == "" || names[name] || !validNode(node) {
			return errSubscription
		}
		names[name] = true
		r.NodeCount++
	}
	for _, v := range groups {
		g, _ := v.(map[string]any)
		name := stringField(g, "name")
		if name == "" || names[name] {
			return errSubscription
		}
		names[name] = true
		switch stringField(g, "type") {
		case "select", "url-test", "fallback", "load-balance", "relay":
		default:
			return errSubscription
		}
		members, _ := g["proxies"].([]any)
		use, _ := g["use"].([]any)
		if len(members)+len(use) == 0 && g["include-all"] != true && g["include-all-proxies"] != true && g["include-all-providers"] != true {
			return errNoNodes
		}
		for _, item := range use {
			id, ok := item.(string)
			if !ok || providers[id] == nil {
				return errSubscription
			}
		}
	}
	if len(proxies)+len(providers) == 0 {
		if len(rules) == 0 {
			return errNoNodes
		}
		r.Format = "无节点规则配置"
		if len(rules) == 1 && strings.EqualFold(strings.TrimSpace(fmt.Sprint(rules[0])), "MATCH,DIRECT") {
			r.Format = "直连配置"
		}
	}
	return nil
}

func builtinTarget(name string) bool {
	switch strings.ToUpper(name) {
	case "DIRECT", "REJECT", "REJECT-DROP", "PASS", "PASS-RULE", "COMPATIBLE", "DNS":
		return true
	}
	return false
}

func (r *Result) fromNodes(items []any, doc map[string]any) error {
	if len(items) > MaxNodes {
		return errSubscriptionSize
	}
	if doc == nil {
		doc = map[string]any{}
	}
	providers, _ := doc["proxy-providers"].(map[string]any)
	nodes := make([]map[string]any, 0, len(items))
	budget := MaxBytes
	for _, item := range items {
		if line, ok := item.(string); ok {
			converted := convertLink(strings.TrimSpace(line))
			for _, node := range converted {
				encoded, err := json.Marshal(node)
				if err != nil || len(encoded) > budget {
					return errSubscriptionSize
				}
				budget -= len(encoded)
			}
			if len(converted) == 0 {
				r.Skipped++
			}
			nodes = append(nodes, converted...)
		} else if node, ok := item.(map[string]any); ok {
			// SIP008 and Shadowsocks JSON exports.
			if node["type"] == nil && node["method"] != nil && node["server_port"] != nil {
				node["type"], node["cipher"], node["port"] = "ss", node["method"], node["server_port"]
				if node["name"] == nil {
					node["name"] = node["remarks"]
				}
			}
			if validNode(node) {
				nodes = append(nodes, node)
			} else {
				r.Skipped++
			}
		} else {
			r.Skipped++
		}
		if len(nodes) > MaxNodes {
			return errSubscriptionSize
		}
	}
	if len(nodes) == 0 && len(providers) == 0 {
		return errNoNodes
	}
	if r.Format != "节点链接" && r.Format != "节点提供者" {
		r.Format = "节点列表"
	}
	r.NodeCount += len(nodes)
	used := make(map[string]int)
	unique := func(name string) string {
		base := name
		for used[name] != 0 {
			used[base]++
			name = fmt.Sprintf("%s-%d", base, used[base])
		}
		used[name] = 1
		return name
	}
	names := make([]string, 0, len(nodes))
	for i, node := range nodes {
		name := stringField(node, "name")
		if name == "" {
			name = fmt.Sprintf("%s-%d", strings.ToUpper(stringField(node, "type")), i+1)
		}
		if strings.ContainsAny(name, ",\r\n") || builtinTarget(name) || strings.EqualFold(name, "GLOBAL") {
			name = strings.NewReplacer(",", "，", "\r", " ", "\n", " ").Replace(name) + "节点"
		}
		name = unique(name)
		node["name"] = name
		names = append(names, name)
	}
	groupName := unique("节点选择")
	group := map[string]any{"name": groupName, "type": "select"}
	if len(names) > 0 {
		doc["proxies"] = nodes
		group["proxies"] = names
	} else {
		delete(doc, "proxies")
	}
	if len(providers) > 0 {
		use := make([]string, 0, len(providers))
		for name := range providers {
			use = append(use, name)
		}
		sort.Strings(use)
		group["use"] = use
	}
	doc["proxy-groups"] = []any{group}
	doc["rules"] = []string{"MATCH," + groupName}
	content, err := yaml.Marshal(doc)
	if err != nil {
		return errSubscription
	}
	r.Body = string(content)
	return nil
}
