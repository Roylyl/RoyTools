package app

import (
	"strings"

	"github.com/metacubex/mihomo/component/iface"
	"github.com/metacubex/mihomo/dns"
)

func NotifyDnsChanged(dnsList string) {
	var addr []string
	if len(dnsList) > 0 {
		addr = strings.Split(dnsList, ",")
	}
	iface.FlushCache()
	dns.UpdateSystemDNS(addr)
	dns.FlushCacheWithDefaultResolver()
}
