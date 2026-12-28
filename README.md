<p align="center">
  <img src="RoyTools-icon.png" width="120" alt="RoyTools应用图标">
</p>

<h1 align="center">RoyTools</h1>

<p align="center">在Windows、Mac、Android、iPhone和iPad上听歌、看同步歌词、下载歌单，也可以用Mihomo管理代理和分流。</p>

<p align="center">
  <a href="https://github.com/Roylyl/RoyTools/releases/latest"><img src="https://img.shields.io/github/v/release/Roylyl/RoyTools?style=flat-square&amp;display_name=tag&amp;label=%E5%B7%B2%E5%8F%91%E8%A1%8C&amp;color=007AFF" alt="最新公开发行版本"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Roylyl/RoyTools?style=flat-square&amp;label=%E8%AE%B8%E5%8F%AF&amp;color=555555" alt="开源许可证"></a>
  <a href="https://github.com/Roylyl/RoyTools/releases"><img src="https://img.shields.io/github/downloads/Roylyl/RoyTools/total?style=flat-square&amp;label=%E7%B4%AF%E8%AE%A1%E4%B8%8B%E8%BD%BD&amp;color=007AFF" alt="发行附件累计下载量"></a>
  <a href="https://github.com/Roylyl/RoyTools/stargazers"><img src="https://img.shields.io/github/stars/Roylyl/RoyTools?style=flat-square&amp;label=Stars&amp;color=555555" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="windows/README.md"><img src="https://img.shields.io/badge/Windows-x64-007AFF?style=flat-square" alt="Windows版使用与构建指南"></a>
  <a href="macos/README.md"><img src="https://img.shields.io/badge/macOS-14%2B-555555?style=flat-square" alt="macOS14及以上，Apple芯片"></a>
  <a href="#下载与安装"><img src="https://img.shields.io/badge/Android-12%2B-007AFF?style=flat-square" alt="Android12及以上"></a>
  <a href="ios/README.md"><img src="https://img.shields.io/badge/iOS%2FiPadOS-17%2B-555555?style=flat-square" alt="iOS与iPadOS17及以上"></a>
</p>

<p align="center">
  <a href="https://github.com/Roylyl/RoyTools/releases">下载发行版</a> · <a href="#快速开始">快速开始</a> · <a href="#代理分流与节点">分流模式</a> · <a href="CHANGELOG.md#roytools234">2.3.4更新日志</a> · <a href="#从源码构建">源码构建</a> · <a href="https://github.com/Roylyl/RoyTools/issues">问题反馈</a>
</p>

## 下载与安装

在[GitHub发行页](https://github.com/Roylyl/RoyTools/releases)展开附件（Assets），按下表选择RoyTools2.3.4。iPhone和iPad请在Mac上通过Xcode安装。

| 平台 | 运行要求 | 安装方式 |
| --- | --- | --- |
| [Windows](windows/README.md) | Windows10版本2004及以上，x64 | 运行`RoyTools-2.3.4-x64-Setup.exe`并按提示授权。默认安装给所有用户，也可选「仅为我安装」。升级前先在托盘选择「退出RoyTools」。 |
| [Mac](macos/README.md) | macOS14及以上，Apple芯片 | 打开`RoyTools-2.3.4-macOS-arm64.dmg`，将RoyTools拖入「应用程序」，从那里启动。 |
| Android | Android12及以上，arm64-v8a | 安装`RoyTools-2.3.4.apk`。旧版签名相同即可覆盖更新。 |
| iPhone、iPad | iOS17或iPadOS17及以上 | [完整版](ios/README.md#构建)需要签名团队具备Packet Tunnel和App Groups能力。使用免费开发者账户可安装[无VPN版](ios/iOS免费开发者无VPN版本安装方法.md)，保留音乐、下载和后台播放。 |

## 快速开始

首次听歌无需配置代理。打开「音乐→全部歌曲」，按歌名、歌手或专辑搜索，点一首歌开始播放。点底部迷你播放器可看同步歌词、调整进度或打开播放队列。

需要使用代理时，请准备自己的订阅或Clash/Mihomo配置文件。

1. 在「代理→配置」导入HTTPS订阅或本地配置文件，选中要用的配置。
2. 回到代理首页，分流选「默认」即可沿用这份配置的规则。Windows和Mac可先选「系统代理」。
3. 打开代理开关。Android和iOS完整版首次连接时，按系统提示允许建立VPN。需要更换出口时，进入「代理节点」测速并选择节点。

## 四端使用体验

RoyTools2.3.4启动时会打开上次使用的栏目。从其他栏目切回「音乐」，可以接着浏览刚才的歌单、专辑或音乐设置。Windows和Android再次点击已选中的「音乐」可返回音乐首页。Mac、iPhone和iPad还会保留搜索条件、排序和列表位置。

| 平台 | 播放与操作 |
| --- | --- |
| Windows | 主窗口采用原生WinUI控件。左上角返回键旁显示整机网速，代理页单独显示代理流量的速度。在迷你播放器上左右拖动、横滑触控板或按住Shift滚动鼠标滚轮即可切歌。 |
| Mac | 播放详情左侧显示封面、歌名、专辑和歌手，右侧显示滚动歌词、进度条和播放控件。双栏随窗口大小调整。 |
| Android | 底部保留「音乐」「代理」「刷新率」「设置」。在播放详情页点封面或专辑名进入专辑，点歌手名查看作品。合唱歌曲可分别选择歌手，返回时回到播放详情。 |
| iPhone、iPad | 可从锁屏和控制中心控制播放。完整版在切换分流时复用当前VPN隧道，保留路由和DNS设置。无VPN版同样支持恢复音乐页面和分享歌曲。 |

Android从2.3.4起移除了通知转发、Telegram聊天和对应的系统分享入口，不再申请读取其他应用通知的权限。[查看完整更新日志](CHANGELOG.md)

## 音乐播放与下载

- 曲库平时读取本地目录。点击「音乐→设置→检查曲库更新」，即可从[Roylyl/Music](https://github.com/Roylyl/Music)同步歌曲目录、歌单和分享页索引。离线时仍能浏览上次保存的目录、播放已下载的歌曲。
- 播放时可以插播下一首、调整队列或设置定时关闭。Windows优先加载当前歌曲和可见曲目的封面，同一专辑共用封面缓存。系统媒体控件会随切歌更新封面。
- 单曲、专辑和歌单都可下载。在「正在下载」查看进度与速度、调整顺序、暂停或移除任务。开启「边听边存」后，完整缓存的歌曲会自动加入「已下载曲目」。
- 分享时只发送一条[网页版播放器](https://roylyl.top/music/)链接，中文和特殊字符会自动编码。有独立分享页时可看到封面、歌名和歌手，尚无独立页面时直接定位到对应曲目。

## 代理分流与节点

接管方式决定哪些流量进入RoyTools，分流模式决定哪些请求走代理，节点和代理组决定代理出口。

使用同一份配置时，四端都可以在连接中切换下列模式，无需重新选点。已建立的连接沿用原出口，新连接按新规则分流。新规则加载失败时继续使用原规则。

Windows、Mac和Android在短暂断网时保持代理开关开启，联网后自动识别可用网络。Android在Wi-Fi与移动网络之间切换时，还会刷新网络接口和DNS缓存。

| 模式 | 转发方式 |
| --- | --- |
| 默认 | 使用订阅或本地配置自带的规则和代理组。要撤销手动选点，在节点页选择「恢复服务商默认」。 |
| 规则 | 按Roylyl分流规则决定代理或直连。 |
| 音乐 | 仅代理RoyTools音乐模块中匹配音乐域名的请求，包括曲库、音频、歌词和封面。其他流量直连。 |
| AI | 代理AIforHK规则匹配的域名和IP，其他流量直连。 |
| 全局 | 交给RoyTools的流量全部走代理。可在节点页指定出口，或自动选用可用代理。 |
| 直连 | 交给RoyTools的流量直接连接。 |

「规则」「音乐」「AI」命中代理规则时，沿用订阅为该流量分配的代理组及组内选择。订阅未分配代理出口时，使用备用出口。

### 订阅、规则与共享

- Windows在「配置」选择「添加订阅」，Android选择「导入订阅」。支持HTTP或HTTPS地址、一键导入链接、Base64订阅和节点分享链接，可识别Clash配置、SIP008及部分sing-box出站配置。Android也可以扫码导入。
- Windows和Android批量导入时每行填写一个订阅地址，一次最多20个。个别地址失效时，其余订阅仍可导入。请将节点链接与订阅地址分批粘贴。
- 服务商的规则和节点随「代理→配置」中的订阅更新。「代理→检查规则更新」只更新「规则」「音乐」「AI」使用的[仓库规则包](docs/ROUTING_RULES.md)，无需升级应用。
- 「代理节点」支持单独或批量测速。要让同一网络中的其他设备使用代理，可在「局域网共享」设置端口并开启监听，再复制HTTP或SOCKS5地址到对应设备。

## 桌面端使用

Windows和Mac都可以在代理运行时切换「系统代理」与「TUN模式」。遵循系统代理设置的应用可用前者，需要通过虚拟网卡接管流量时选后者。从TUN切回系统代理时，依赖虚拟网卡的连接可能需要重连。

| 操作 | Windows | Mac |
| --- | --- | --- |
| 服务授权 | 首次使用TUN或从2.3.3升级后提示服务不支持在线切换时，先关闭代理，再到「设置→代理后台服务」点「授权或修复」。 | 两种接管方式共用后台服务，首次连接时按提示授权。需要重新注册时，到「设置→权限→代理后台服务」点「修复后台服务」。 |
| 查看连接状态 | 托盘图标在未连接时使用原图，系统代理连接后为黄底，TUN连接后为红底。 | 菜单栏的RoyTools字标依次用白色、黄色、红色表示未连接、系统代理和TUN。 |
| 恢复窗口 | 最小化后点任务栏图标，关闭窗口后左键单击托盘图标。 | 收起窗口后点程序坞图标。若已从程序坞选择「退出」，在菜单栏选择「显示RoyTools」。 |
| 完全退出 | 右键单击托盘图标，选择「退出RoyTools」。 | 在菜单栏选择「退出RoyTools」。 |

收起窗口后，播放和代理可以继续运行。托盘或菜单栏可启停代理、播放或暂停、打开收藏歌单。代理登录自启动默认关闭，开启后登录时静默进入托盘或菜单栏。需要排查问题时，可从「设置→日志记录与导出」按音乐、代理、应用分类查看和导出日志。

Mac另有刘海面板，可在侧栏的「刘海」中开启，单独设置登录自启动。鼠标悬停在屏幕顶部即可展开播放器，查看封面、进度和电池状态。授予辅助功能权限后，可用刘海进度条显示音量和内建屏幕亮度。

## 移动端功能

### Android刷新率控制

手机连接Wi-Fi、开启开发者选项并允许RoyTools发送通知后，打开刷新率总开关，按「配置辅助服务→打开无线调试」进入系统设置。选择「使用配对码配对设备」，在RoyTools通知中输入6位配对码。若需手动填写连接端口，请使用系统「无线调试」首页显示的端口。

页面显示「辅助服务运行中」后，即可选择自适应、低刷新率或高刷新率。自适应模式在触控时升频、静置后降频，可用档位取决于设备。

### 小组件与控制中心

Android和iOS完整版可通过桌面小组件启停代理、切换分流模式和控制播放。iOS18及以上还可在控制中心添加代理开关。

## 从源码构建

请保留完整仓库。Windows和Mac构建代理核心时都会读取`ios/Engine/`的Go依赖清单和`android/core/src/foss/golang/clash/`的Mihomo源码。以下步骤均从仓库根目录开始。

| 平台 | 构建步骤 | 指南 |
| --- | --- | --- |
| Windows | 准备Node.js22.12.0及以上、npm、Go1.26、.NET 8 SDK和PowerShell7。进入`windows/`后依次运行`npm.cmd ci`和`npm.cmd run dist`。安装包输出到`windows/build/installer/`。 | [构建与启动](windows/README.md#从源码构建) · [代理实现](windows/PROXY.md) |
| Mac | 准备Apple芯片Mac、Xcode26及以上、Go1.26.10和Python3。依次运行`bash ios/scripts/fetch-geodata.sh`、`bash macos/build-core.sh`和`bash macos/build-app.sh --helper macos/build/RoyToolsMacCore --dmg`。DMG输出到`macos/build/`。 | [构建、签名与公证](macos/README.md#构建) |
| Android | 准备JDK21、Android SDK35并配置发行签名。在Windows上运行`.\构建.ps1 -BuildType Release`，也可运行`bash android/gradlew -p android :app:assembleMetaRelease`。 | [发行签名](docs/BUILDING.md#release签名) · [构建与离线资源](docs/BUILDING.md) |
| iPhone、iPad | 准备Mac、Xcode26及以上和Go1.26.10。完整版先运行`bash ios/scripts/build-engine.sh`和`bash ios/scripts/fetch-geodata.sh`，再打开`ios/RoyTools.xcodeproj`，为主应用、隧道和小组件选择同一签名团队。 | [Xcode构建与签名](ios/README.md#构建) |

## 来源与许可

RoyTools的代理功能基于Clash-Meta-Plus、ClashMetaForAndroid和Mihomo。Android刷新率模块使用Adaptive-Hz和Shizuku。Mac刘海面板沿用Boring Notch的播放器和提示条，并通过MediaRemoteAdapter接入系统媒体。Windows版的界面和系统媒体控件参考WinPlay，代理接管参考Clash Verge Rev。[Windows组件许可](windows/NOTICE.md) · [上游来源](docs/UPSTREAM.md) · [第三方组件与许可](THIRD_PARTY.md)

项目以GNU GPLv3分发。上游组件保留各自的版权与许可，歌曲、歌词和专辑封面适用各自的权利条件。[许可证](LICENSE) · [版权声明](NOTICE) · [隐私政策](PRIVACY_POLICY.md) · [贡献指南](CONTRIBUTING.md)
