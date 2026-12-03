package main

import (
	"bufio"
	"fmt"
	"net"
	"strings"
	"testing"
)

func TestTunnelStartupHandshake(t *testing.T) {
	cases := []struct {
		name, acknowledgement, errorContains string
	}{
		{"ready", "ready", ""},
		{"name conflict", "busy", "已有名为RoyTools的网络适配器"},
		{"failed initialization", "failed", "虚拟网卡初始化失败"},
		{"old service closes without starting", "", "请在设置中修复服务"},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			client, service := net.Pipe()
			defer client.Close()
			message := make(chan string, 1)
			go func() {
				defer service.Close()
				line, _ := bufio.NewReader(service).ReadString('\n')
				message <- line
				if tt.acknowledgement != "" {
					fmt.Fprintln(service, tt.acknowledgement)
				}
			}()
			err := requestTunnel(client, 23456)
			if line := <-message; line != "start-v2 23456\n" {
				t.Fatalf("unexpected handshake %q", line)
			}
			if tt.errorContains == "" {
				if err != nil {
					t.Fatal(err)
				}
			} else if err == nil || !strings.Contains(err.Error(), tt.errorContains) {
				t.Fatalf("unexpected startup result: %v", err)
			}
		})
	}
}
