package config

import (
	"encoding/json"
	"sync"

	proc "github.com/metacubex/mihomo/component/process"
	"github.com/metacubex/mihomo/config"
	"github.com/metacubex/mihomo/tunnel"
)

// Keep the subscription's effective defaults, including persistent overrides,
// independently of the session mode used when the profile was first loaded.
type routingBase struct {
	path        string
	mode        tunnel.TunnelMode
	processMode proc.FindProcessMode
}

type routingOverride struct {
	Mode      string                    `json:"mode"`
	Preset    string                    `json:"roytools-preset"`
	Rules     []string                  `json:"roytools-proxy-rules"`
	Providers map[string]map[string]any `json:"roytools-proxy-rule-providers"`
}

var routingLock sync.Mutex
var activeRouting *routingBase

func ApplySessionRouting(path, content string) bool {
	// Avoid blocking a binder thread while a different profile is being loaded.
	if !routingLock.TryLock() {
		return false
	}
	defer routingLock.Unlock()
	base := activeRouting
	if base == nil || path != base.path {
		return false
	}
	var next routingOverride
	if json.Unmarshal([]byte(content), &next) != nil {
		return false
	}
	mode, processMode := base.mode, base.processMode
	if next.Mode != "" {
		var ok bool
		if mode, ok = tunnel.ModeMapping[next.Mode]; !ok {
			return false
		}
	}
	switch next.Preset {
	case "music", "roylyl", "ai":
		if mode != tunnel.Rule || len(next.Rules) == 0 {
			return false
		}
		if next.Preset == "music" {
			processMode = proc.FindProcessStrict
		}
	case "":
		if len(next.Rules) != 0 || len(next.Providers) != 0 {
			return false
		}
	default:
		return false
	}
	if err := patchProviders(&config.RawConfig{RuleProvider: next.Providers}, path); err != nil {
		return false
	}
	if err := config.ApplyRoyToolsRouting(mode, next.Rules, next.Providers, "", next.Mode == "global", processMode); err != nil {
		return false
	}
	WriteOverride(OverrideSlotSession, content)
	return true
}
