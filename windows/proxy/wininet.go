// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Per-connection WinINet options, the same API used by Clash Verge Rev/sysproxy-rs.
// Only change the default LAN connection. Individually configured dial-up connections keep their own policy.
var internet = windows.NewLazySystemDLL("wininet.dll")
var setOption = internet.NewProc("InternetSetOptionW")
var queryOption = internet.NewProc("InternetQueryOptionW")
var freeGlobal = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalFree")

type option struct {
	ID    uint32
	_     [unsafe.Sizeof(uintptr(0)) - 4]byte
	Value uint64 // the WinINet union contains a FILETIME even on 32-bit Windows
}
type options struct {
	Size          uint32
	Connection    *uint16
	Count, Failed uint32
	Items         *option
}
type inetConfig struct {
	Flags               uint32
	Server, Bypass, PAC string
}
type lease struct{ Before, Applied inetConfig }

func queryOptions(items []option) error {
	list := options{Count: uint32(len(items)), Items: &items[0]}
	list.Size = uint32(unsafe.Sizeof(list))
	size := list.Size
	ok, _, err := queryOption.Call(0, 75, uintptr(unsafe.Pointer(&list)), uintptr(unsafe.Pointer(&size)))
	if ok == 0 {
		return err
	}
	return nil
}
func readOptions() (inetConfig, error) {
	flags := []option{{ID: 10}} // Prefer the UI flags to preserve the user's WPAD checkbox.
	if err := queryOptions(flags); err != nil {
		flags[0] = option{ID: 1}
		if err = queryOptions(flags); err != nil {
			return inetConfig{}, err
		}
	}
	items := []option{{ID: 2}, {ID: 3}, {ID: 4}}
	if err := queryOptions(items); err != nil {
		return inetConfig{}, err
	}
	str := func(value uint64) string {
		v := uintptr(value)
		if v == 0 {
			return ""
		}
		defer freeGlobal.Call(v)
		return windows.UTF16PtrToString((*uint16)(unsafe.Pointer(v)))
	}
	return inetConfig{uint32(flags[0].Value), str(items[0].Value), str(items[1].Value), str(items[2].Value)}, nil
}
func writeOptions(value inetConfig) error {
	server, e := windows.UTF16PtrFromString(value.Server)
	if e != nil {
		return e
	}
	bypass, e := windows.UTF16PtrFromString(value.Bypass)
	if e != nil {
		return e
	}
	pac, e := windows.UTF16PtrFromString(value.PAC)
	if e != nil {
		return e
	}
	items := []option{{ID: 1, Value: uint64(value.Flags)}, {ID: 2, Value: uint64(uintptr(unsafe.Pointer(server)))}, {ID: 3, Value: uint64(uintptr(unsafe.Pointer(bypass)))}, {ID: 4, Value: uint64(uintptr(unsafe.Pointer(pac)))}}
	list := options{Count: uint32(len(items)), Items: &items[0]}
	list.Size = uint32(unsafe.Sizeof(list))
	ok, _, err := setOption.Call(0, 75, uintptr(unsafe.Pointer(&list)), uintptr(list.Size))
	runtime.KeepAlive(server)
	runtime.KeepAlive(bypass)
	runtime.KeepAlive(pac)
	runtime.KeepAlive(items)
	if ok == 0 {
		return err
	}
	for _, id := range []uintptr{95, 37} {
		ok, _, err = setOption.Call(0, id, 0, 0)
		if ok == 0 {
			return err
		}
	}
	return nil
}
func acquireWinInet(home string, port int) error {
	before, err := readOptions()
	if err != nil {
		return err
	}
	applied := inetConfig{Flags: 3, Server: fmt.Sprintf("127.0.0.1:%d", port), Bypass: "<local>;localhost;127.*;[::1]", PAC: before.PAC}
	b, _ := json.Marshal(lease{before, applied})
	f := filepath.Join(home, "wininet-lease.json")
	handle, err := os.CreateTemp(home, ".wininet-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(handle.Name())
	_, err = handle.Write(b)
	if err == nil {
		err = handle.Sync()
	}
	ce := handle.Close()
	if err != nil {
		return err
	}
	if ce != nil {
		return ce
	}
	from, err := windows.UTF16PtrFromString(handle.Name())
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(f)
	if err != nil {
		return err
	}
	if err = windows.MoveFileEx(from, to, windows.MOVEFILE_WRITE_THROUGH); err != nil {
		return err
	}
	if err = writeOptions(applied); err != nil {
		return err
	}
	actual, err := readOptions()
	if err != nil || actual != applied {
		return errors.New("Windows未应用RoyTools系统代理")
	}
	return nil
}
func checkSystemProxy(port int) error {
	active, err := readOptions()
	if err != nil {
		return errProbeFailed
	}
	if active.Flags&2 == 0 || active.Server != fmt.Sprintf("127.0.0.1:%d", port) {
		return errProxyChanged
	}
	return nil
}

func readLease(home string) (lease, error) {
	b, err := os.ReadFile(filepath.Join(home, "wininet-lease.json"))
	if err != nil {
		return lease{}, err
	}
	var l lease
	if json.Unmarshal(b, &l) != nil || l.Applied.Server == "" {
		return lease{}, errors.New("系统代理恢复记录无法读取")
	}
	return l, nil
}

func releaseWinInet(home string) error {
	l, err := readLease(home)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	current, err := readOptions()
	if err != nil {
		return err
	}
	if current.Server == l.Applied.Server {
		restored := current
		restored.Server = l.Before.Server
		if current.Flags == l.Applied.Flags {
			restored.Flags = l.Before.Flags
		}
		if current.Bypass == l.Applied.Bypass {
			restored.Bypass = l.Before.Bypass
		}
		if err = writeOptions(restored); err != nil {
			return err
		}
		confirmed, err := readOptions()
		if err != nil || confirmed != restored {
			return errors.New("Windows未确认恢复原代理设置")
		}
	}
	return os.Remove(filepath.Join(home, "wininet-lease.json"))
}
