// SPDX-License-Identifier: GPL-3.0-or-later
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;

internal sealed class NetworkSpeed
{
    [DllImport("iphlpapi.dll")]
    static extern uint GetIfTable2(out IntPtr table);
    [DllImport("iphlpapi.dll")]
    static extern void FreeMibTable(IntPtr table);

    // Windows SDK netioapi.h, x64 MIB_IF_TABLE2 and MIB_IF_ROW2. Skip both MAC
    // address buffers, the network GUID and all packet counters.
    const int TableStart = 8, RowSize = 1352, Luid = 0, Description = 542;
    const int Type = 1128, Access = 1144, Flags = 1152, OperStatus = 1156, MediaState = 1164;
    const int InOctets = 1208, OutOctets = 1280;
    const int Hardware = 1, Filter = 2, Disconnected = 16, Paused = 32, LowPower = 64, Endpoint = 128;

    struct Sample { internal ulong Sent, Received; }
    Dictionary<long, Sample> previous;
    long lastTick;

    // A guest may have only a synthetic Ethernet NIC. Do not count host-only
    // adapters, packet tunnels or the host's virtual switch a second time.
    static bool GuestEthernet(IntPtr row)
    {
        if (Marshal.ReadInt32(row, Type) != 6 || Marshal.ReadInt32(row, Access) != 2) return false;
        string name = Marshal.PtrToStringUni(IntPtr.Add(row, Description)).ToLowerInvariant();
        return !name.Contains("loopback") && !name.Contains("tunnel") && !name.Contains("wintun")
            && !name.Contains("wireguard") && !name.Contains("tap-") && !name.Contains("vpn")
            && !name.Contains("host-only") && !name.Contains("virtual ethernet adapter");
    }

    static Dictionary<long, Sample> Capture()
    {
        var samples = new Dictionary<long, Sample>();
        IntPtr table;
        uint error = GetIfTable2(out table);
        if (error != 0) throw new Win32Exception((int)error);
        try
        {
            bool physical = false;
            int count = Marshal.ReadInt32(table);
            for (int i = 0; i < count; i++)
            {
                var row = IntPtr.Add(table, TableStart + i * RowSize);
                int flags = Marshal.ReadByte(row, Flags);
                int type = Marshal.ReadInt32(row, Type);
                if ((flags & (Filter | Endpoint)) != 0 || type == 24 || type == 53 || type == 131) continue;
                if (Marshal.ReadInt32(row, OperStatus) != 1 || Marshal.ReadInt32(row, MediaState) == 2 ||
                    (flags & (Disconnected | Paused | LowPower)) != 0) continue;
                if ((flags & Hardware) != 0)
                {
                    if (!physical) samples.Clear();
                    physical = true;
                }
                else if (physical || !GuestEthernet(row)) continue;
                samples[Marshal.ReadInt64(row, Luid)] = new Sample {
                    Sent = unchecked((ulong)Marshal.ReadInt64(row, OutOctets)),
                    Received = unchecked((ulong)Marshal.ReadInt64(row, InOctets))
                };
            }
            return samples;
        }
        finally { FreeMibTable(table); }
    }

    internal void Read(out double up, out double down)
    {
        Dictionary<long, Sample> current;
        try { current = Capture(); }
        catch (Win32Exception) { previous = null; throw; }
        long now = Stopwatch.GetTimestamp();
        double seconds = (now - lastTick) / (double)Stopwatch.Frequency;
        up = down = 0;
        // Drop the baseline after sleep, a missing interface or a driver reset.
        if (previous != null && seconds >= 0.1 && seconds <= 5)
        {
            foreach (var item in current)
            {
                Sample old, value = item.Value;
                if (!previous.TryGetValue(item.Key, out old) || value.Sent < old.Sent || value.Received < old.Received) continue;
                up += (value.Sent - old.Sent) / seconds;
                down += (value.Received - old.Received) / seconds;
            }
        }
        previous = current;
        lastTick = now;
    }
}
