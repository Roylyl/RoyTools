# RoyTools macOS

Mac版复用iPad的音乐、设置和代理界面。代理页提供订阅和本地YAML管理、六档代理模式、节点与代理组、测速、规则更新和局域网共享。内置Mihomo支持系统代理和TUN两种接管方式。

## 使用本机代理

1. 在「代理→配置」导入HTTPS订阅或本地Clash/Mihomo YAML，选择要使用的配置。
2. 回到代理首页，在「接管方式」选择「系统代理」或「TUN模式」，然后打开代理开关。
3. 连接期间可直接切换六档分流模式。新连接按新规则分流，已建立的连接沿用原出口。

「系统代理」和「TUN模式」也可以在连接时直接切换。RoyTools先启用新的接管方式，再释放原来的接管方式。切回系统代理后，不遵循系统代理设置的应用将不再由RoyTools接管，原先使用虚拟网卡的连接可能需要重连。

系统代理适用于遵循macOS系统代理设置的应用。关闭时恢复RoyTools修改的设置。如果上次恢复中断，代理页会提供「恢复系统代理」。

TUN通过虚拟网卡接管流量，适用于不读取系统代理设置的应用。关闭TUN会清理虚拟网卡、路由和临时DNS。

请从「应用程序」目录启动RoyTools。系统代理和TUN共用后台服务。首次连接时，如果macOS需要批准，点击授权提示里的「打开系统设置」，在「登录项与扩展」中允许RoyTools后台运行。应用会继续连接，后续启停可复用授权。

「设置→权限→代理后台服务」显示注册和连接状态。更新应用后若显示「签名不匹配」或「已获准，连接失败」，点「修复后台服务」并确认重新注册。

支持独立代理设置的应用可手动使用`127.0.0.1:17897`的HTTP、HTTPS或SOCKS5代理。给同一网络内的其他设备使用时，在「局域网共享」开启共享，设置固定端口，并复制对应的HTTP或SOCKS5地址。[Apple的Mac代理设置指引](https://support.apple.com/guide/mac-help/change-proxy-settings-on-mac-mchlp2591/mac)

## 窗口和菜单栏

启动时打开上次选中的侧栏页面。从其他页面切回「音乐」时，会回到上次浏览的专辑、歌单或音乐设置。点底部播放器打开播放详情，左侧显示专辑封面、歌名、专辑和歌手，右侧显示滚动歌词、进度条和播放控件。

代理开启后，窗口退到后台仍会统计上传和下载速度。短时断网会保留代理开关，网络恢复后继续转发。

点窗口左上角红色按钮可收起主窗口，从程序坞点RoyTools图标即可重新打开。在程序坞选择「退出」会同时隐藏窗口和程序坞图标，已开启的刘海与代理继续在后台运行。此时从菜单栏选择「显示RoyTools」可回到主窗口。

菜单栏字标在未连接时为白色，系统代理连接后为黄色，TUN连接后为红色。菜单里可启停代理、播放或暂停、打开收藏歌单。选择「退出RoyTools」会先关闭当前代理会话，再退出应用。

「设置→登录时启动」提供独立的「刘海自启动」和「代理自启动」，默认均关闭。开启后，登录时仅显示菜单栏图标。「设置→日志记录与导出」可按音乐、代理或应用查看并导出日志。

## 刘海面板

在左栏「刘海」开启面板。将鼠标移到屏幕顶部的刘海位置，0.1秒后面板会展开。播放器的五个按钮依次是随机播放、上一首、播放/暂停、下一首和循环播放。播放界面使用封面色和模糊封面背景。暂停3秒后收起播放动态，全屏时保留面板。

面板可在支持的硬件上显示音量、屏幕亮度及键盘背光。打开总开关时，RoyTools会申请替换系统HUD所需的辅助功能权限。 [Boring Notch项目](https://github.com/TheBoredTeam/boring.notch) · [MediaRemoteAdapter许可证](Notch/MediaRemoteAdapter/LICENSE)

## 构建

使用Apple Silicon Mac、Xcode26或更新版本、Go1.26.10和Python3。从仓库根目录执行：

```bash
bash macos/build-core.sh
bash macos/build-app.sh --helper macos/build/RoyToolsMacCore --dmg
```

Mac Catalyst应用和`RoyTools-版本号-macOS-arm64.dmg`输出到`macos/build/`。运行需要搭载Apple芯片且使用macOS14或更新版本的Mac。构建从iOS源码生成独立的临时Xcode项目，复用仓库中的Mihomo及规则逻辑。如果`ios/Engine/GeoData/`已准备好，构建会一并打包GeoData。

构建默认使用本机临时签名。公开发行时，在构建命令中传入`--sign-identity "Developer ID Application: 证书名称"`，并对生成的DMG进行Apple公证。TUN后台服务会在启动核心前检查它的签名。 [Apple公证指南](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

## 实现参考

Clash Verge Rev分别通过系统代理和管理员批准的服务接入Mihomo。RoyTools使用macOS系统配置设置代理，使用Service Management注册TUN后台服务。TUN会话的DNS通过临时系统记录生效。 [Clash Verge Rev服务实现](https://github.com/clash-verge-rev/clash-verge-rev/blob/main/src-tauri/src/core/service.rs) · [Mihomo TUN文档](https://wiki.metacubex.one/en/config/inbound/tun/)
