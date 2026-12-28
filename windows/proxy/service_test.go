package main

import (
	"bufio"
	"fmt"
	"net"
	"strings"
	"testing"

	"github.com/tailscale/go-winio"
)

type delayedPipe struct {
	net.Conn
	timedOut bool
}

func (p *delayedPipe) Read(b []byte) (int, error) {
	if !p.timedOut {
		p.timedOut = true
		return 0, winio.ErrTimeout
	}
	return p.Conn.Read(b)
}

func TestTunnelDelayedReply(t *testing.T) {
	client, service := net.Pipe()
	defer client.Close()
	defer service.Close()
	go func() {
		scanner := bufio.NewScanner(service)
		for _, reply := range []string{"ready", "pending", "ready"} {
			if !scanner.Scan() || scanner.Text() != "status" {
				return
			}
			fmt.Fprintln(service, reply)
		}
	}()
	e := &engine{bridge: &delayedPipe{Conn: client}}
	for i, want := range []error{errProbeFailed, nil, errTunnelLost, nil} {
		if got := e.checkTunnel(); got != want {
			t.Fatalf("poll %d: got %v, want %v", i, got, want)
		}
	}
}

func TestTunnelStopAfterTimeout(t *testing.T) {
	client, service := net.Pipe()
	defer client.Close()
	defer service.Close()
	go func() {
		scanner := bufio.NewScanner(service)
		if scanner.Scan() && scanner.Text() == "status" {
			fmt.Fprintln(service, "ready")
		}
		if scanner.Scan() && scanner.Text() == "stop" {
			fmt.Fprintln(service, "stopped")
		}
	}()
	e := &engine{home: t.TempDir(), bridge: &delayedPipe{Conn: client}}
	if got := e.checkTunnel(); got != errProbeFailed {
		t.Fatalf("expected timeout, got %v", got)
	}
	if err := e.close(); err != nil {
		t.Fatal(err)
	}
}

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
