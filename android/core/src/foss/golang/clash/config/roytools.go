// SPDX-License-Identifier: GPL-3.0-only
package config

import (
	"errors"
	"io"

	"github.com/metacubex/mihomo/component/process"
	P "github.com/metacubex/mihomo/constant/provider"
	R "github.com/metacubex/mihomo/rules"
	RB "github.com/metacubex/mihomo/rules/bundle"
	RP "github.com/metacubex/mihomo/rules/provider"
	T "github.com/metacubex/mihomo/tunnel"
)

func closeLocalRuleProvider(p P.RuleProvider) {
	if closer, ok := p.(io.Closer); ok {
		_ = closer.Close()
	}
}

// ApplyRoyToolsRouting only compiles the local overlay. It deliberately skips
// ParseRawConfig and ApplyConfig, which would rebuild proxies and listeners.
func ApplyRoyToolsRouting(mode T.TunnelMode, rules []string, localProviders map[string]map[string]any, fallback string, forceGlobal bool, processMode ...process.FindProcessMode) error {
	if mode != T.Global && mode != T.Rule && mode != T.Direct {
		return errors.New("invalid tunnel mode")
	}
	if len(rules) > 10000 || len(localProviders) > 100 || len(processMode) > 1 {
		return errors.New("invalid routing options")
	}
	local := make(map[string]P.RuleProvider, len(localProviders))
	defer func() {
		for _, p := range local {
			closeLocalRuleProvider(p)
		}
	}()
	for name, source := range localProviders {
		if !T.IsRoyToolsProvider(name) || source["type"] != "file" {
			return errors.New("expected local RoyTools rule provider")
		}
		p, err := RP.ParseRuleProvider(name, source, R.ParseRule, RB.MakeBundleFile)
		if err != nil {
			return errors.New("invalid local rule provider")
		}
		local[name] = p
		if p.VehicleType() != P.File {
			return errors.New("expected file provider")
		}
	}
	preset, err := parseRules(rules, T.Proxies(), local, nil, "RoyTools proxy rules")
	if err != nil {
		return err
	}
	used := make(map[string]bool)
	for _, r := range preset {
		for _, name := range r.ProviderNames() {
			used[name] = true
		}
	}
	for name, p := range local {
		if !used[name] {
			closeLocalRuleProvider(p)
			delete(local, name)
			continue
		}
		if err := p.Initial(); err != nil {
			return errors.New("cannot load local rule provider")
		}
	}
	retired, err := T.ReplaceRoyToolsRouting(mode, preset, local, fallback, forceGlobal, processMode...)
	if err != nil {
		return err
	}
	local = nil // the tunnel now owns these providers
	for _, old := range retired {
		closeLocalRuleProvider(old)
	}
	return nil
}
