# hhc-clash 方案（Electron 版）

## 1. 目标与边界

**终态目标**：Windows 10/11 上双击即用。导入 Clash 订阅或本地 YAML，启动内核，一键开系统代理，浏览器和常见桌面程序走代理出网；退出时干净还原。

**不在初版做**：TUN 虚拟网卡模式（架构先设计好，见第 10 节）、分流规则可视化编辑器、多平台首发（macOS/Linux 只留接口）。

**硬约束**：每个里程碑结束时都必须产出一个能在 Windows 上安装/运行的产物，并且能完成该阶段声明的功能。没有 Windows 可验证产物的阶段视为未完成。

## 2. 已定决策

| 项 | 结论 |
|---|---|
| 客户端形态 | Electron 常规 GUI（卡片/侧边栏，鼠标为主），不走终端风格 |
| 配置来源 | 订阅 URL 下载 + 本地 YAML 导入，两者都支持 |
| 内核接入 | 官方 `mihomo.exe` 独立子进程，不内嵌 |
| 代理生效方式 | 初版仅系统代理；TUN 留到 v0.2 |
| 首版平台 | Windows x64；macOS 只用于开发调试 |
| 出包方式 | macOS 本机交叉构建 Windows 便携 zip，手动上传到远程 Windows，不走 CI |
| 验证方式 | RDP 直连远程 Windows；每阶段附验收清单，功能性验证优先看 `--selftest` 报告 |
| 产物形态 | M0~M4 只出便携 zip；M5 出 NSIS 安装包 |

## 3. 交付节奏：每阶段一个 Windows 可用产物

每个阶段版本号递增，产物命名 `hhc-clash-<version>-win-x64-<stage>.zip`，用户数据目录跨版本保留，便于连续升级验证。

| 阶段 | 版本 | 这个包在 Windows 上能干什么 | 验收动作 |
|---|---|---|---|
| M0 | 0.1.0-m0 | 双击启动窗口，托盘常驻，关窗缩托盘，单实例；能导出日志 | 双击能开、托盘菜单可用、退出干净、`--selftest` 通过 |
| M1 | 0.1.0-m1 | 启动内置内核并探活，界面显示内核版本、监听端口、实时日志 | 7890 端口在监听，日志无报错，杀进程能自动重启 |
| M2 | 0.1.0-m2 | 导入订阅或本地 YAML，列出策略组与节点，测延迟，切模式 | 手动把浏览器代理设为 127.0.0.1:7890 后能访问外网 |
| M3 | 0.1.0-m3 | 一键开关系统代理，退出或崩溃后自动还原 | 不用手动配浏览器即可上网；强杀进程后重启能自愈 |
| M4 | 0.1.0-m4 | 实时速率、连接列表、设置页（开机自启、端口、订阅自动更新） | 连续开关代理 10 次无残留，速率曲线正确 |
| M5 | 1.0.0 | 正式安装包、图标、许可证、可选签名、更新检查 | 干净机器装完即用，卸载无残留 |

关键调整：**「能上网」在 M2 而不是 M3**。M2 起就有可自用的产物，M3 只是把手动配浏览器这一步自动化掉，降低每个阶段之间空转的风险。

## 4. 架构

```text
┌─────────────────────────── Electron ────────────────────────────┐
│  Renderer (React)                                               │
│      │  IPC (contextBridge, 类型化 RPC)                         │
│  Main Process                                                   │
│   ├── CoreManager   启动/停止/健康检查/崩溃重启                  │
│   ├── CoreLauncher  可替换：本地 spawn（v0.1）/ 服务代启（v0.2） │
│   ├── ApiClient     external-controller HTTP + WebSocket        │
│   ├── ConfigStore   profiles/*.yaml → 生成 runtime config.yaml  │
│   ├── SysProxy      Windows 注册表 + InternetSetOption 刷新     │
│   ├── SelfTest      --selftest 无界面自检，产出报告文件         │
│   └── Tray         托盘菜单、单实例锁、开机自启                  │
└─────────────┬───────────────────────────────────────────────────┘
              │ spawn（stdout/stderr 收进环形日志缓冲 + 落盘）
        mihomo.exe
        ├── mixed-port 127.0.0.1:7890      ← 系统代理指向这里
        ├── external-controller 127.0.0.1:9090（随机 secret）
        └── 配置由主进程写入 userData/runtime/core/config.yaml
```

**为什么内核用独立进程**：官方 release 直接复用，升级只换一个 exe；内核崩溃不拖垮 UI；mihomo 是 GPL-3.0，作为独立可执行文件分发，正文不静态链接。

**关键抽象**：`CoreLauncher` 接口只有 `Start(configPath, opts) / Stop() / PID()`。v0.1 用本地 spawn 实现，v0.2 加一个通过命名管道请求 SYSTEM 服务代启的实现，上层探活、日志、重启逻辑不用改。

## 5. 技术选型

| 层 | 选择 | 说明 |
|---|---|---|
| 壳 | Electron + electron-vite | 主进程 Node，渲染进程 Vite + React + TS |
| UI | React 18 + Tailwind | 侧边栏：概览 / 配置 / 代理 / 日志 / 设置 |
| 内核 | mihomo v1.19.x（win-amd64） | 构建时下载 + SHA256 校验，打进产物 |
| 内核控制 | external-controller REST + WS | `/version` `/configs` `/proxies` `/providers` `/connections`，WS `/traffic` `/logs` |
| 系统代理 | `reg.exe` 写注册表 + PowerShell P/Invoke 刷新 | 后续可换 koffi 直调 wininet |
| 打包 | electron-builder（zip 优先，NSIS 留到 M5） | 内核放 `extraResources` |
| 出包 | macOS 上 `electron-builder --win zip` | zip 目标不需要 wine，NSIS 才需要 |
| 状态持久化 | `userData/` 下 JSON + YAML | 不引入数据库 |

## 6. 目录结构

```text
hhc-clash/
├── package.json
├── electron.vite.config.ts
├── electron-builder.yml
├── src/
│   ├── main/
│   │   ├── index.ts            入口、单实例、窗口生命周期、CLI 参数分发
│   │   ├── core/manager.ts     内核生命周期与自动重启
│   │   ├── core/launcher.ts    CoreLauncher 接口 + 本地实现
│   │   ├── core/api.ts         controller 客户端（HTTP + WS 复用）
│   │   ├── config/store.ts     订阅下载、多配置、运行时配置生成
│   │   ├── sysproxy/win32.ts   注册表 + 刷新；index.ts 按平台分发
│   │   ├── selftest.ts         无界面自检
│   │   ├── logger.ts           文件日志 + 环形缓冲
│   │   ├── tray.ts
│   │   └── ipc.ts              注册所有 IPC handler
│   ├── preload/index.ts        仅暴露白名单方法
│   ├── renderer/               React 页面
│   └── shared/types.ts         IPC 契约与共享类型
├── resources/mihomo/           构建产物内内核（git 忽略）
├── scripts/
│   ├── fetch-core.mjs          按平台下载 mihomo + 校验
│   └── pack-win.mjs            交叉构建 Windows zip，附验收清单
├── docs/
│   ├── PLAN.md
│   └── acceptance/M<n>.md      每阶段验收清单，随包分发
├── service/                    v0.2 提权服务（Go，独立 go.mod，暂不建）
```

## 7. 数据模型

```text
userData/
├── profiles/<id>.yaml      用户配置原件（只读，不手改）
├── profiles/<id>.meta.json 名称、来源 URL、最后更新时间
├── runtime/core/config.yaml  每次启动由"原件 + 覆盖项"重新生成
├── settings.json           UI 设置、上次选中配置、端口、自启开关
├── proxy.dirty             系统代理脏标记（存在即说明上次没正常还原）
└── logs/
    ├── app.log             应用日志，按天滚动
    └── core.log            内核 stdout/stderr
```

生成运行时配置时只覆盖这几项，其余原样保留：`mixed-port`、`external-controller`、`secret`、`log-level`、`tun.enable=false`。

## 8. 里程碑明细

### M0 骨架（0.1.0-m0）
electron-vite + React + TS 跑通，单实例锁，托盘菜单（显示/退出），关窗缩托盘，`logger.ts` 落盘，`shared/types.ts` 定义 IPC 契约，`--selftest` 框架，CI 出 zip + NSIS。

### M1 内核接入（0.1.0-m1）
`fetch-core.mjs` 下载校验、`CoreLauncher` 本地实现、spawn 与优雅退出、`/version` 探活、端口占用探测与自动改端口、日志面板接 WS `/logs`、异常退出 3 次内自动重启（间隔递增）。内置一份最小配置（仅 DIRECT）用于验证链路。

### M2 配置与节点（0.1.0-m2）
本地 YAML 导入、订阅 URL 下载与 UA 处理、多配置切换与更新（更新时保留 `select` 记忆）、策略组与节点列表、手动切换、延迟测试、模式切换（规则/全局/直连）。此版本手动配浏览器代理即可出网。

### M3 系统代理（0.1.0-m3）
注册表写入与 `InternetSetOption` 刷新、一键开关、脏标记自愈、托盘显示代理状态、退出与崩溃还原。详见第 9 节。

### M4 体验完善（0.1.0-m4）
实时上下行速率、活动连接列表、设置页（开机自启、开机自动开代理、端口、订阅自动更新）、日志按天滚动与清理。

### M5 可分发（1.0.0）
NSIS 安装包打磨、图标、GPL 许可证与源码地址说明、可选代码签名、更新检查、卸载清理验证。

## 9. Windows 系统代理实现要点

写入 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`：

```
ProxyEnable  = 1
ProxyServer  = 127.0.0.1:7890
ProxyOverride= <local>;127.*;10.*;172.16.*;172.17.*;172.18.*;172.31.*;192.168.*
```

- 只给 http/https 混用一个端口，不写 `socks=`，避免部分程序解析失败
- **写完必须刷新**，否则浏览器读不到新值：
  `wininet.dll!InternetSetOptionW(NULL, INTERNET_OPTION_SETTINGS_CHANGED=39, NULL, 0)`，再 `INTERNET_OPTION_REFRESH=37`
- 关闭代理：`ProxyEnable=0` + 同样的刷新调用
- `netsh winhttp set proxy` 只影响系统级 WinHTTP 服务，与浏览器是两回事，默认不动
- 崩溃残留防护：开代理前写 `proxy.dirty`，正常退出删除；下次启动发现脏标记就强制还原
- 已知上限：UWP/商店应用、游戏、部分工具不读系统代理，这是系统代理模式的固有缺陷，只能靠 TUN 解决

## 10. TUN 模式：v0.2 架构预留

初版不实现，但这层现在就定下来，避免 M1 写死。

**为什么单独一个服务**：创建虚拟网卡和修改路由必须管理员权限，而 GUI 不该以管理员身份运行。所以拆成 GUI（普通权限）+ Windows 服务（SYSTEM）两层。

```text
GUI (普通用户)
  │ 命名管道 \\.\pipe\hhc-clash-svc
  │ JSON-RPC + 每次启动随机生成的共享密钥
  ▼
hhc-clash-service.exe (Windows 服务, SYSTEM)
  ├── 校验调用方：GUI 安装路径 + 签名，不符拒绝
  ├── 调 CoreLauncher 以管理员身份启动/停止 mihomo
  └── 网卡与路由：创建 wintun 网卡、写默认路由、配 DNS、加防火墙放行
```

**现在就做的三处预留**

1. `CoreLauncher` 抽成接口，v0.1 只有 `LocalLauncher`
2. 运行时配置生成保留 `tun` 段，v0.1 恒为 `enable: false`
3. 设置页留「TUN 模式」开关位，先置灰

**v0.2 实现要点**

- `wintun.dll`（WireGuard 项目，MIT，已签名）随包分发，注意架构匹配
- mihomo 侧：`tun: { enable: true, stack: mix, auto-route: true, auto-detect-interface: true, dns-hijack: ["any:53"] }`
- **路由冲突必须处理**：`route-exclude-address` 排除内网网段、公司 VPN 服务器地址、VPN 虚拟网卡网段。叠加外网 VPN 使用时，VPN 服务器自身流量若不排除会被 TUN 吞掉，导致 VPN 断连或死循环
- 服务防篡改：拒绝非预期路径调用，日志单独落盘
- 卸载必须清理网卡与路由，否则残留会导致卸载后机器无法上网

## 11. 构建与验证回路

开发机是 macOS，验证机是远程 Windows（RDP），不走 CI。每个阶段的完整动作固定成一条回路：

```text
本机 npm run pack:win
  ├── fetch-core.mjs --platform win   下载并校验 mihomo-windows-amd64.exe
  ├── electron-vite build
  └── electron-builder --win zip
        → dist/hhc-clash-<ver>-win-x64.zip
        → zip 内附 验收-M<n>.md，远程解压后照着点
手动上传 zip → 远程 Windows 解压 → 双击运行 / 跑 --selftest → 回报结果
```

**M0 第一件事不是写功能，是打通这条回路**：先出一个只有空窗口的 zip，确认能在远程 Windows 上双击运行、日志与 selftest 报告能取回。回路不通，后面每个阶段都验证不了，等于白做。

**为什么 macOS 能打 Windows zip**：zip 目标只做资源替换、压缩打包，不涉及安装器，不需要 wine。**NSIS 安装包必须有 wine 或 Windows 环境**，所以 M5 的安装包要到时在远程 Windows 机器上打，或本机装 wine 再试，这一点要在 M5 之前确认，不能到那步才发现。

**预期外的失败要有退路**：如果 macOS 交叉构建出问题（app-builder 换 exe 资源失败、签名相关报错），退路是让远程 Windows 直接跑 `npm run dev` 做验证，或者本机装 wine。M0 就要把这个退路试一次，别留在 M3。

**分平台内核**：`scripts/fetch-core.mjs --platform <win|darwin>`，产物里内核已就位，运行时不再联网下载。本机开发用 darwin 内核跑 UI 模块，但 `sysproxy/win32.ts` 在 macOS 上只能验证到编译通过，行为必须在远程 Windows 上验。

**`--selftest` 检查项**（按阶段累加，未实现的标记 skip）
- 内核 exe 存在、`-v` 能报版本
- 目标端口可绑定
- 配置能解析、关键字段符合预期
- controller `/version` 可达（M1 起）
- 注册表读写与刷新调用成功、能读回 `ProxyEnable`（M3 起）
- 输出：控制台摘要 + `userData/logs/selftest-<时间>.txt`

**每阶段验收清单**：`docs/acceptance/M<n>.md`，逐条写「怎么做 / 期望什么 / 失败时取证什么」。随包放进 zip 根目录，避免远程验证时还要回来看仓库。

**远程环境的已知限制**
- 装 VPN 前没有外网，订阅下载会失败 → M2 的本地 YAML 导入必须先通，验证时带一个样本 YAML 一起传
- RDP 断开或会话锁屏时 Electron 渲染可能异常，功能性验证优先看日志和 selftest 报告，不靠截图
- 传包靠手动上传，不依赖应用内自动更新

## 12. 风险与对策

| 风险 | 对策 |
|---|---|
| GPL-3.0 分发义务 | 内核独立 exe + 安装包内附许可证与源码地址 |
| 未签名 exe 被杀软误报 | 先写白名单说明；后续买代码签名证书 |
| 7890/9090 被占用 | 启动前探测端口，自动挑可用端口并回写配置 |
| 内核退出时代理没关，整机断网 | 脏标记 + 退出钩子 + 启动时自愈 |
| 订阅更新覆盖用户手选节点 | 更新只换 `proxies/proxy-providers`，保留 `select` 记忆 |
| 用户配置里本身带 `tun: true` | 生成运行时配置时强制覆盖为 false，避免普通权限下启动直接失败 |
| 远程验证只能靠 RDP 截图 | `--selftest` 报告 + 文件日志；GUI 只看关键路径 |
| macOS 交叉构建 Windows 包失败 | M0 就试一次 zip 交叉构建；失败退到远程 Windows 跑 `npm run dev` 或本机装 wine |
| NSIS 安装包无法在 macOS 上打 | M5 前确认：远程 Windows 上打包，或本机装 wine |
| Electron 体积/内存（~100MB） | 接受；IPC 契约与 UI 解耦，日后想迁 Tauri 可复用 |

## 13. 待确认

1. M5 安装包：本机 electron-builder 交叉打 NSIS；Wine 非必需（当前 macOS 走 UninstallerReader）
2. 代码签名：本版不做；首次运行会被 SmartScreen 拦一次，需要点"仍要运行"
