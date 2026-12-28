<p align="center">
  <img src="../RoyTools-icon.png" width="112" alt="RoyTools应用图标">
</p>

<h1 align="center">RoyTools for Windows</h1>

<p align="center">在Windows上听歌、离线下载，用Mihomo管理系统代理和TUN分流。</p>

<p align="center">
  <a href="package.json"><img src="https://img.shields.io/badge/Windows%E6%BA%90%E7%A0%81-2.3.4-007AFF?style=flat-square" alt="Windows源码版本2.3.4"></a>
  <a href="#安装与快速开始"><img src="https://img.shields.io/badge/Windows-x64-555555?style=flat-square" alt="Windows x64"></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-555555?style=flat-square" alt="GNU GPLv3许可证"></a>
  <a href="https://github.com/Roylyl/RoyTools/releases"><img src="https://img.shields.io/github/downloads/Roylyl/RoyTools/total?style=flat-square&amp;label=%E9%A1%B9%E7%9B%AE%E5%8F%91%E8%A1%8C%E4%B8%8B%E8%BD%BD%E9%87%8F&amp;color=007AFF" alt="RoyTools项目发行附件累计下载量"></a>
  <a href="https://github.com/Roylyl/RoyTools/stargazers"><img src="https://img.shields.io/github/stars/Roylyl/RoyTools?style=flat-square&amp;color=555555" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="https://github.com/Roylyl/RoyTools/releases">下载Windows安装包</a> · <a href="#安装与快速开始">快速开始</a> · <a href="#代理与分流">代理与分流</a> · <a href="#从源码构建">源码构建</a> · <a href="../README.md">项目首页</a> · <a href="https://github.com/Roylyl/RoyTools/issues">问题反馈</a>
</p>

## 安装与快速开始

适用于Windows10版本2004及以上的x64系统。在[GitHub发行页](https://github.com/Roylyl/RoyTools/releases)展开附件（Assets），选择文件名以`-x64-Setup.exe`结尾的安装包。

1. 运行`RoyTools-2.3.4-x64-Setup.exe`，按Windows提示授权。首次安装默认选中「所有用户」，也可以选择「仅为我安装」。
2. 首次打开进入「音乐」，在「全部歌曲」中选曲即可播放。以后启动时会回到上次浏览的页面，包括歌单、专辑和代理组。
3. 需要代理时，进入「代理→配置」，选择「添加订阅」粘贴订阅地址或节点链接，也可用「导入配置文件」打开本地Clash/Mihomo配置。选好配置后返回代理首页，选择「系统代理」和「默认」模式，再打开代理开关。

覆盖安装或卸载前，从系统托盘选择「退出RoyTools」。卸载入口位于Windows的「已安装的应用」，也可直接运行安装目录下的`Uninstall RoyTools.exe`。

## 音乐与离线下载

- 从其他栏目切回音乐，会回到上次停留的页面。再次点击已选中的「音乐」返回音乐首页。用窗口左上角的返回键或Alt+左方向键返回上一级。
- 点击迷你播放器查看封面和滚动歌词。在迷你播放器上左右拖动、横向滑动触控板或按住Shift滚动鼠标滚轮即可切歌。直接滚动滚轮可浏览下方列表。
- 从全部歌曲、专辑、歌单或「我喜欢」浏览，按歌名、歌手或专辑搜索。全屏播放器支持歌词跟随、播放队列、下一首插播、拖动进度和定时关闭。也可用Windows系统媒体控件播放、暂停或切歌。
- 单曲、专辑和歌单都可下载。进入「音乐→设置→正在下载」查看任务进度和速度，调整优先顺序、暂停或取消，最多同时下载5项。启用「边听边存」后，完整缓存的曲目会加入「已下载曲目」。
- 曲库启动时读取本地目录。要同步歌曲、歌单和分享索引，点击「音乐→设置→检查曲库更新」。分享歌曲时会打开Windows共享面板，只发送一条[网页版播放器](https://roylyl.top/music/)链接。[Roylyl/Music曲库](https://github.com/Roylyl/Music)

## 代理与分流

在代理首页的「接管方式」选择系统代理或TUN。系统代理适用于遵循Windows代理设置的应用。TUN通过名为「RoyTools」的虚拟网卡接管流量。首次使用TUN，或从2.3.3升级后提示后台服务不支持在线切换时，先关闭代理，再到「设置→代理后台服务」点击「授权或修复」。

完成授权后，可在代理开启时直接切换接管方式。下方的六档分流也可以随时切换，已有连接保留原出口，新连接使用新规则。断网时开关保持开启，页面显示「等待网络恢复」。标题栏左侧显示整机实时网速，代理页单独显示经过代理的网速。

「添加订阅」支持HTTP和HTTPS地址、一键导入链接、Base64订阅和节点分享链接。批量粘贴订阅地址时每行一条，最多20条。节点链接请与订阅地址分开导入。

| 模式 | 分流方式 |
| --- | --- |
| 默认 | 使用服务商或本地配置自带的分流规则和代理组。 |
| 规则 | 使用RoyTools规则区分代理与直连。 |
| 音乐 | 仅将RoyTools音乐模块中匹配曲库域名的请求交给代理。 |
| AI | 代理AI规则匹配的域名和IP，其余流量直连。 |
| 全局 | 进入RoyTools的流量统一走代理。 |
| 直连 | 进入RoyTools的流量直接连接。 |

连接后，在「代理节点」可调整代理组、选择节点和测速。「规则」「音乐」「AI」沿用订阅中的代理组及组内选择，订阅没有为命中的请求分配代理出口时可用备用出口。「默认」模式可在节点页选择「恢复服务商默认」。

「代理→检查规则更新」更新「规则」「音乐」「AI」三档使用的仓库规则。服务商的规则跟随「代理→配置」里的订阅更新。在「局域网共享」开启监听后，可复制HTTP或SOCKS5地址给同一网络中的设备使用。[规则更新说明](../docs/ROUTING_RULES.md)

## 托盘与设置

最小化后可点击任务栏图标恢复窗口。关闭窗口后，播放和代理可继续运行。左键单击托盘图标可重新打开窗口，右键菜单可启停代理、控制播放、打开收藏歌单或退出应用。连上系统代理时图标变为黄底，连上TUN时变为红底，断开后恢复应用原色。

- 「设置→外观」支持跟随系统、浅色和深色主题。「设置→登录时启动」里的「代理自启动」默认关闭，启用后登录Windows时静默进入托盘并尝试连接上次选中的配置。
- 「设置→日志记录与导出」可按音乐、代理和应用查看或导出日志。「关于→应用更新」可检查GitHub上的Windows发行版。

## 从源码构建

准备完整的RoyTools仓库、Node.js22.12.0及以上（推荐24）、npm、Go1.26、.NET 8 SDK和PowerShell7。Windows代理核心与Android共用[Mihomo源码和订阅解析器](../android/core/src/foss/golang/clash/)，构建时还会读取[iOS核心的依赖清单](../ios/Engine/go.mod)，请保留这两个目录。

首次构建会下载WinUI所需的Windows App SDK、Electron、Go依赖和Mihomo地理库。安装包已包含WinUI运行时和地理库。

在仓库根目录打开PowerShell，运行以下命令构建安装包。

```powershell
cd windows
npm.cmd ci
npm.cmd run dist
```

安装包输出到`windows/build/installer/RoyTools-<版本>-x64-Setup.exe`。若要构建后直接复制到桌面，可在`windows/`下用`pwsh -NoProfile -File .\scripts\build-installer.ps1 -Desktop`替代最后一条命令。

在`windows/`下安装依赖后，也可直接从源码启动。以下命令先准备Mihomo核心与地理库，再打开开发窗口。

```powershell
npm.cmd run build:proxy
pwsh -NoProfile -File .\scripts\fetch-geodata.ps1
npm.cmd start
```

## 来源与许可

代理使用Mihomo，Windows网络接管参考Clash Verge Rev。桌面样式和系统媒体桥参考WinPlay。RoyTools以GNU GPLv3分发，上游组件与数据适用各自的许可。[Windows代理实现](PROXY.md) · [Windows组件与数据许可](NOTICE.md) · [项目许可证](../LICENSE)
