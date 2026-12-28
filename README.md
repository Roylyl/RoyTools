<p align="center">
  <img src="RoyTools-icon.png" width="120" alt="RoyTools应用图标">
</p>

<h1 align="center">RoyTools</h1>

<p align="center">在Windows、Mac、Android、iPhone和iPad上浏览Roylyl Music曲库、离线听歌，用Mihomo管理代理与分流。</p>

<p align="center">
  <a href="https://github.com/Roylyl/RoyTools/releases/latest"><img src="https://img.shields.io/github/v/release/Roylyl/RoyTools?style=flat-square&amp;display_name=tag&amp;label=%E5%B7%B2%E5%8F%91%E8%A1%8C&amp;color=007AFF" alt="最新公开发行版本"></a>
  <a href="#下载与安装"><img src="https://img.shields.io/badge/Android-12%2B-007AFF?style=flat-square" alt="Android12及以上"></a>
  <a href="#下载与安装"><img src="https://img.shields.io/badge/iOS%20%2F%20iPadOS-17%2B-555555?style=flat-square" alt="iOS与iPadOS17及以上"></a>
  <a href="#下载与安装"><img src="https://img.shields.io/badge/macOS-14%2B-007AFF?style=flat-square" alt="macOS14及以上，Apple芯片"></a>
  <a href="windows/README.md"><img src="https://img.shields.io/badge/Windows-x64-555555?style=flat-square" alt="Windows x64使用与构建指南"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Roylyl/RoyTools?style=flat-square&amp;label=%E8%AE%B8%E5%8F%AF&amp;color=555555" alt="开源许可证"></a>
  <a href="https://github.com/Roylyl/RoyTools/releases"><img src="https://img.shields.io/github/downloads/Roylyl/RoyTools/total?style=flat-square&amp;label=%E7%B4%AF%E8%AE%A1%E4%B8%8B%E8%BD%BD&amp;color=007AFF" alt="发行附件累计下载量"></a>
  <a href="https://github.com/Roylyl/RoyTools/stargazers"><img src="https://img.shields.io/github/stars/Roylyl/RoyTools?style=flat-square&amp;label=Stars&amp;color=555555" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="https://github.com/Roylyl/RoyTools/releases">下载发行版</a> · <a href="#下载与安装">选择平台</a> · <a href="ios/README.md">安装iPhone与iPad版</a> · <a href="CHANGELOG.md">更新日志</a> · <a href="#从源码构建">源码构建</a> · <a href="https://github.com/Roylyl/RoyTools/issues">问题反馈</a>
</p>

## 下载与安装

在[GitHub发行页](https://github.com/Roylyl/RoyTools/releases)展开附件（Assets），按设备选择安装包。各平台的版本可能不同，具体变化见[更新日志](CHANGELOG.md)。

| 平台 | 运行要求 | 安装方式 |
| --- | --- | --- |
| Windows | Windows10版本2004及以上，x64 | 运行`RoyTools-2.3.4-x64-Setup.exe`，可选择为所有用户或仅为当前用户安装。[Windows指南](windows/README.md) |
| Mac | Apple芯片，macOS14及以上 | 打开`RoyTools-2.3.3-macOS-arm64.dmg`，将RoyTools拖入「应用程序」，从那里启动。[Mac指南](macos/README.md) |
| Android | arm64-v8a，Android12及以上 | 安装`RoyTools-2.3.4.apk`。已安装同签名旧版的设备可覆盖更新。 |
| iPhone、iPad | iOS17或iPadOS17及以上 | 通过Xcode从源码安装。完整版的VPN需要签名团队具备Packet Tunnel和App Groups能力。免费开发者账户可安装无VPN的「RoyTools Beta」用于听歌和下载。[完整版安装](ios/README.md) · [免费账户安装](ios/iOS免费开发者无VPN版本安装方法.md) |

## 快速开始

- 听歌时，打开「音乐→全部歌曲」搜索歌名、歌手或专辑，也可从歌单选曲。点底部迷你播放器查看同步歌词和播放队列。
- 曲库平时读取本地目录。要获取新歌、歌单和分享页索引，点击「音乐→设置→检查曲库更新」。离线时仍可浏览上次保存的目录，播放已下载的歌曲。[曲库仓库](https://github.com/Roylyl/Music) · [网页版播放器](https://roylyl.top/music/)
- 使用代理时，在「代理→配置」导入自己的HTTPS订阅或本地Clash/Mihomo配置文件，选中后返回代理首页。桌面端可先选「系统代理」，移动端完整版首次连接时按提示允许VPN。分流模式选「默认」即可沿用服务商规则。

## 音乐播放与下载

- 全屏播放器支持同步歌词、拖动进度、调整队列、下一首插播和定时关闭。Windows系统媒体控件以及iPhone、iPad的锁屏和控制中心可显示当前封面并控制播放。
- 单曲、专辑和歌单均可离线下载。「正在下载」可查看进度与速度、调整顺序、暂停或移除任务。开启「边听边存」后，完整缓存的歌曲会自动加入已下载列表。
- 分享歌曲只发送一条链接。已有独立分享页的歌曲会显示封面、歌名和歌手，新歌在专页发布前直接打开网页版播放页。

## 代理分流与节点

代理模式决定哪些流量走代理。在「代理节点」可以选择使用的节点或代理组。Windows和Android从2.3.4起可在代理开启时直接切换分流模式，已有连接沿用原出口，新连接应用新规则。短暂断网时，代理开关保持开启。

在「代理→配置」中，Windows选择「添加订阅」，Android选择「导入订阅」。可以粘贴订阅地址、客户端一键导入链接、Base64订阅或节点分享链接。批量导入时每行填写一个地址，一次最多20个订阅。节点链接请单独一批导入。

| 模式 | 转发方式 |
| --- | --- |
| 默认 | 由服务商配置决定分流和代理组。节点页初始显示「服务商默认」。主动选择后可点「恢复服务商默认」清除当前配置的手动选择。 |
| 规则 | 按Roylyl分流规则决定代理或直连。 |
| 音乐 | 代理RoyTools访问匹配音乐域名的请求，包括曲库、音频、歌词和封面。 |
| AI | 代理AIforHK规则匹配的域名和IP，其他流量直连。 |
| 全局 | 交给RoyTools的流量全部走代理。可在节点页指定出口，或自动选用可用代理。 |
| 直连 | 交给RoyTools的流量直接连接。 |

「规则」「音乐」「AI」命中代理规则时，沿用订阅为该流量分配的代理组及组内选择。订阅未分配代理出口时，使用备用出口。

「配置」支持编辑和批量更新订阅，「代理节点」支持单独或批量测速。需要给其他设备使用时，在「局域网共享」设置端口，将显示的HTTP或SOCKS5地址填到同一网络的设备上。分流规则可在代理首页独立更新。[规则更新说明](docs/ROUTING_RULES.md)

## 桌面端使用

Windows和Mac都支持系统代理与TUN。遵循系统代理设置的应用可选「系统代理」。需要通过虚拟网卡接管流量时选「TUN模式」。两端都可以从托盘或菜单栏启停代理、播放或暂停、打开收藏歌单和显示主窗口。

| 操作 | Windows | Mac |
| --- | --- | --- |
| 首次授权 | 系统代理使用当前用户设置。首次使用TUN，在「设置→代理后台服务」点「授权或修复」。 | 系统代理和TUN共用后台服务，首次连接时按提示授权。 |
| 查看连接状态 | 托盘图标在未连接时使用原图，系统代理连接后为黄底，TUN连接后为红底。 | 菜单栏的RoyTools字标依次用白色、黄色、红色表示未连接、系统代理和TUN。 |
| 转入后台与退出 | 关闭窗口后，播放和代理继续运行。从托盘选「退出RoyTools」可完全退出。 | 在程序坞选「退出」会转入后台并隐藏程序坞图标。从菜单栏选「退出RoyTools」可完全退出。 |

两端的代理登录自启动默认关闭，可在「设置」开启。启用后，登录时静默进入托盘或菜单栏。需要排查问题时，可从「设置→日志记录与导出」按音乐、代理、应用分类查看和导出日志。

Mac另有刘海面板，可在侧栏的「刘海」中开启，单独设置登录自启动。鼠标悬停在屏幕顶部即可展开播放器，查看封面、进度和电池状态。授予辅助功能权限后，可用刘海进度条显示音量和内建屏幕亮度。

## Android专属功能

### 通知转发

在Telegram联系@BotFather，用`/newbot`创建机器人，打开与机器人的对话并发送一条消息。然后在「通知转发→转发设置」填入Bot Token，获取Chat ID，授予通知使用权并发送测试消息。

RoyTools会过滤重复、常驻和分组摘要通知，断网后重试待发消息，超过24小时的任务会过期。Chat入口支持与配置的会话双向收发文字、图片、视频和文件。聊天记录保存在本机，可在「转发设置→数据管理」清理。[隐私说明](PRIVACY_POLICY.md)

### 刷新率控制

手机连接Wi-Fi、开启开发者选项并允许RoyTools发送通知后，打开刷新率总开关，按「配置辅助服务→打开无线调试」进入系统设置。选择「使用配对码配对设备」，在RoyTools通知中输入6位配对码。若需手动填写连接端口，请使用系统「无线调试」首页显示的端口。

页面显示「辅助服务运行中」后，即可选择自适应、低刷新率或高刷新率。自适应模式在触控时升频、静置后降频，可用档位取决于设备。

## 移动端小组件

Android和iOS完整版可通过桌面小组件启停代理、切换代理模式和控制播放。iOS18及以上还可在控制中心添加代理开关。

## 从源码构建

| 平台 | 从仓库根目录开始 | 指南 |
| --- | --- | --- |
| Android | 准备JDK21、Android SDK35并配置发行签名，运行`bash android/gradlew -p android :app:assembleMetaRelease`。 | [发行签名与构建](docs/BUILDING.md#release签名) · [Windows及离线构建](docs/BUILDING.md) |
| iPhone、iPad | 准备Xcode26或更新版本，在构建Mihomo核心并准备GeoData后，打开`ios/RoyTools.xcodeproj`。 | [Xcode构建与签名](ios/README.md) |
| Mac | 在Apple芯片Mac上运行`bash macos/build-core.sh`，再运行`bash macos/build-app.sh --helper macos/build/RoyToolsMacCore --dmg`。DMG输出到`macos/build/`。 | [构建、发行签名与公证](macos/README.md#构建) |
| Windows | 准备Node.js22.12.0及以上、npm、Go1.26、.NET 8 SDK和PowerShell7。进入`windows/`后依次运行`npm.cmd ci`和`npm.cmd run dist`。安装包输出到`windows/build/installer/`。 | [构建安装包与直接启动](windows/README.md#从源码构建) · [Windows代理实现](windows/PROXY.md) |

## 来源与许可

RoyTools的代理功能基于Clash-Meta-Plus、ClashMetaForAndroid和Mihomo。Android刷新率模块使用Adaptive-Hz和Shizuku，通知转发参考sms-telebot与NotificationForwarder。Mac刘海面板沿用Boring Notch的播放器和提示条，并通过MediaRemoteAdapter接入系统媒体。Windows版的界面和系统媒体控件参考WinPlay，代理接管参考Clash Verge Rev。[Windows组件许可](windows/NOTICE.md) · [上游来源](docs/UPSTREAM.md) · [第三方组件与许可](THIRD_PARTY.md)

项目以GNU GPLv3分发。上游组件保留各自的版权与许可，歌曲、歌词和专辑封面适用各自的权利条件。[许可证](LICENSE) · [版权声明](NOTICE) · [贡献指南](CONTRIBUTING.md)
