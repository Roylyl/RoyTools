# Windows代理移植

系统代理和TUN是两种接管流量的方式。进入RoyTools之后，六档分流、配置管理和节点选择都走同一套逻辑。此文是后端的实现与联调指引。当前桌面骨架尚未接管Windows网络。

## 底层源码入口

参照Clash Verge Rev的Windows实现。下表固定到v2.5.10，便于在另一台电脑上找到同一段源码。迁移Windows系统集成时保留RoyTools已有的Mihomo分流行为。

| 阅读顺序 | 在源码里看什么 |
| --- | --- |
| [系统代理协调](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.5.10/src-tauri/src/core/sysopt.rs) · [sysproxy-rs的Windows实现](https://github.com/clash-verge-rev/sysproxy-rs/blob/89ad876a0942c049ae72e1472f9fc3ed62023c5e/src/windows.rs) | 读取当前用户的代理配置，通过WinINet设置代理地址、绕过列表和启用状态，区分手动代理与PAC，并通知系统变更。单独设置WinHTTP不能覆盖这条系统代理路径。 |
| [内核生命周期](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.5.10/src-tauri/src/core/manager/lifecycle.rs) · [服务管理](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.5.10/src-tauri/src/core/service.rs) | 串起配置准备、启动、核心就绪、启用系统设置、停止与失败恢复。结合Windows服务控制管理器检查实际服务状态。 |
| [Windows后台服务](https://github.com/clash-verge-rev/clash-verge-service) · [服务IPC](https://github.com/clash-verge-rev/clash-verge-service-ipc/tree/v2.7.7) | 检查安装与修复所需的权限、客户端与服务的请求范围、核心启动和停止。为RoyTools使用自己的服务名、IPC、配置目录与会话标识，避免操作用户的Clash Verge进程或服务。 |
| [TUN切换](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.5.10/src-tauri/src/feat/tun.rs) · [TUN配置生成](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.5.10/src-tauri/src/enhance/tun.rs) | 对照服务可用性、TUN配置与DNS合并的顺序。由Mihomo打开Windows虚拟网卡、建立路由并处理DNS。 |

## 接入RoyTools

- 点击系统代理开关时，先校验所选配置、启动核心并确认本机监听就绪，再把当前用户的系统代理指向它。保存修改前的启用状态、地址、例外与PAC等本次涉及的配置。关闭、启动中断或崩溃恢复时，仅还原仍属于RoyTools的改动。端口被占用时回报错误并保留原系统设置。
- 普通窗口以当前用户身份运行。安装或修复需要特权的Windows服务时由系统弹出UAC，常规启停复用已获准的服务。使用受访问控制的本机IPC，约束服务能启动的核心及可读写目录。服务拒绝、不可用或核心未就绪时，错误应回到代理页，开关和托盘字标反映实际状态。
- TUN启动前记录本次设备与会话。启动失败、切换方式、断开、退出时清理本次虚拟网卡、路由和临时DNS。默认只监听本机，用户启用局域网共享后才按所选端口开放HTTP/SOCKS5。导入的订阅不能自行打开控制器或额外的监听端口。
- 优先复用[配置合成](../ios/Engine/profile.go)、[Mihomo核心源码](../android/core/src/foss/golang/clash/)和仓库的[规则清单](../routing-version.json)。[现有回归用例](../ios/Engine/engine_test.go)覆盖订阅分组、切换全局/默认、仅音乐请求使用代理和共享端口等行为。保留本仓库的分流修改。Windows服务与网络接管按上表移植。
- 「默认」沿用服务商的规则、分组和节点，可手动调整及恢复。「规则」「音乐」「AI」只决定哪些流量需要代理，命中后按服务商规则选对应组及其节点，缺少出口时才用备用出口。「全局」代理所有已接管流量，「直连」直接连接。分别保存每份配置的手动选择，规则更新后保留有效选择。
- 后端输出核心就绪、实际接管方式、规则版本、速率与错误，窗口和托盘消费同一份状态。配置内的节点凭据、订阅地址中的令牌及本机控制器密钥从导出日志中脱敏。采用第三方代码或随包分发组件时，将对应版本、出处和许可记入项目的第三方清单。

## Windows联调

使用[纯直连配置](fixtures/direct.yaml)与隔离的Windows虚拟机。为同一测试网段准备一个能返回请求标记的本地HTTP端点，保存原系统代理、PAC、DNS和路由作为对照。端点应能实际经过待测路径，留意系统代理的本地地址例外和TUN的路由排除项。测试数据不含个人订阅或服务商节点。

1. 系统代理档使用读取Windows系统代理设置的客户端发请求。在RoyTools的核心连接记录中找到请求，同时核对服务端回执。关闭后验证原配置恢复。有既存代理或PAC时再覆盖一次恢复路径。
2. TUN档保持系统代理关闭，从显式绕过HTTP代理的客户端发请求。结合目标地址的有效路由、核心连接记录和服务端回执确认流量经过TUN。仅访问回环地址不能验证虚拟网卡接管。
3. 验证停止、取消授权、端口冲突、核心意外退出、网络切换以及从托盘退出。确认界面退出连接态、原网络可用、其他应用的代理与虚拟网卡仍可使用。仅需检验分组选路时，使用两个本地测试出口，无需真实服务商节点。
