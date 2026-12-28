// SPDX-License-Identifier: GPL-3.0-only
package tunnel

import (
	"errors"
	"maps"
	"strings"

	"github.com/metacubex/mihomo/component/process"
	C "github.com/metacubex/mihomo/constant"
	P "github.com/metacubex/mihomo/constant/provider"
)

// IsRoyToolsProvider identifies generated per-version rule files, not the
// subscription's ordinary providers, which must retain their update state.
func IsRoyToolsProvider(name string) bool {
	return strings.HasPrefix(name, "roytools-rule-direct-") || strings.HasPrefix(name, "roytools-ai-direct-")
}

// ReplaceRoyToolsRouting publishes one validated revision. The old provider
// objects are retired only after all decisions using the old rules have left.
func ReplaceRoyToolsRouting(next TunnelMode, preset []C.Rule, local map[string]P.RuleProvider, fallback string, forceGlobal bool, lookup ...process.FindProcessMode) ([]P.RuleProvider, error) {
	configMux.Lock()
	defer configMux.Unlock()
	if len(proxies) == 0 {
		return nil, errors.New("proxy session is not active")
	}
	merged := maps.Clone(ruleProviders.Load())
	if merged == nil {
		merged = make(map[string]P.RuleProvider)
	}
	var retired []P.RuleProvider
	for _, r := range royToolsProxyRules {
		for _, name := range r.ProviderNames() {
			if old := merged[name]; old != nil && IsRoyToolsProvider(name) && old.VehicleType() == P.File {
				retired = append(retired, old)
				delete(merged, name)
			}
		}
	}
	for name, p := range local {
		if _, exists := merged[name]; exists {
			return nil, errors.New("rule provider conflicts with subscription")
		}
		merged[name] = p
	}
	ruleProviders.Store(merged)
	royToolsProxyRules = preset
	royToolsFallbackName = fallback
	royToolsForceGlobal = forceGlobal
	if len(lookup) > 0 {
		findProcessMode.Store(lookup[0])
	}
	mode.Store(next)
	return retired, nil
}
