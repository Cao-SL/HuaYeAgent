# 打包与发布

## 本地打包

```bash
pnpm dist            # 当前平台：Windows 产出 NSIS 安装包，macOS 产出 dmg + zip
pnpm dist:dir        # 只产出未压缩的应用目录（快，用于冒烟测试）
pnpm test:packaged   # 对打包产物跑安装包冒烟测试（e2e/packaged.spec.ts）
```

- 产物位置：`apps/desktop/release/<version>/`。
- 配置：`apps/desktop/electron-builder.yml`。

打包要点：
- JS 依赖全部由 electron-vite 打进 `out/`，安装包里唯一的 `node_modules` 是原生模块 node-pty（集成终端）。
  - 它通过 `asarUnpack` 解包，使用 N-API 预编译产物，与 Electron ABI 无关，不需要 `electron-rebuild`。
  - 包里只保留当前平台和架构的预编译产物。
- `scripts/after-pack.cjs` 在签名前给 `spawn-helper` 补上可执行位：Windows 上安装的 node_modules 不保留 POSIX 权限，缺少可执行位时 mac 终端会报 `posix_spawnp failed`。运行时还有一道兜底。
- Linux 没有 node-pty 预编译产物，需要在构建机上 `pnpm install` 时本地编译（需要 node-gyp 工具链）。
- Electron 版本固定为 38.8.6（依赖其内置的 `node:sqlite`），升级前要跑完整 E2E 和安装包冒烟测试。
- electron-builder 不支持在 Windows 上构建 macOS 目标，mac 包只能在 macOS 上打（本地 Mac 或 CI）。

## 安装包冒烟测试

`e2e/packaged.spec.ts` 直接启动打包产物（不是开发版），覆盖只有打包后才会出错的部分：

- `isPackaged` 为真；
- node-pty 位于 `app.asar.unpacked`，只带当前平台的预编译产物，`spawn-helper` 可执行；
- mock 模型的流式对话；
- 集成终端走真实 PTY：执行命令，resize 后宽度变为 77；
- 安装包内的更新服务已启用。

CI 的 `verify` 任务在 Windows 和 macOS 上各打一个 `--dir` 包并运行它。mac 上没有证书时用 ad-hoc 签名，否则 Apple Silicon 无法启动应用。**mac 包的自动化验证就在这里完成。**

## 平台验证状态

| 平台 | 构建 | 验证 |
| --- | --- | --- |
| Windows x64 | 本机 `pnpm dist` | ✅ 安装包冒烟测试 4/4；真实安装、应用内升级（0.1.0→0.1.1）并自动重启、静默卸载均通过 |
| Windows arm64 | 本机交叉产出 | ✅ CI 的 `windows-11-arm`（`platforms.yml`）在 arm64 真机上跑 verify、E2E（26 通过）、打包和安装包冒烟测试（4/4），2026-12-30 首次通过。安装包本身没有在 arm64 机器上装过；解开核对过内容：主程序和 `pty.node` 都是 arm64，只带 `win32-arm64` 的预编译产物 |
| macOS arm64 / x64 | CI `macos-latest` / `release.yml` | ✅ 本开发机是 Windows，无法本地构建或运行；由 CI 跑 verify、E2E 和安装包冒烟测试，2026-12-30 在 Apple Silicon 机器上通过（E2E 27 通过，冒烟测试 4/4）。没有人手动用过。mac 专属的登录 shell 环境与 spawn-helper 修正有单元测试（后者的权限用例只在 POSIX 上运行） |
| Linux x64 | CI `ubuntu-latest`（`platforms.yml`） | ✅ CI 跑 verify（含沙箱的真实 Docker 测试）、E2E（27 通过，含从界面切到 Docker 沙箱执行命令）、目录包的冒烟测试（4/4，含真实终端），再打 AppImage 并直接运行它跑同一份冒烟测试（4/4），2026-12-30 首次通过。AppImage 两种运行方式都试过：解开后运行（`APPIMAGE_EXTRACT_AND_RUN=1`），以及装上 libfuse2 后经 FUSE 挂载运行（用户双击时走这条；Ubuntu 24.04 默认没有 libfuse2，要 `sudo apt install libfuse2t64`）；没有人手动用过 |

### macOS 适配要点

- **PATH**：从 Finder 或 Dock 启动的应用拿不到用户 shell 配置里的 PATH（Homebrew、nvm 等）。
  - 启动时由 `login-env.ts` 用登录交互 shell 读取一次环境并合并，上限 3 秒。
  - 合并后，Agent 命令、终端和 stdio MCP 服务都能找到 node / git。
- **终端**：用 `$SHELL -l` 启动（默认 zsh），与 Terminal.app 的惯例一致。
- **窗口与交互**：
  - 窗口：`hiddenInset` 标题栏、交通灯位置、侧栏 vibrancy；
  - 原生菜单（含编辑菜单，Cmd+C / V 才能用），切换语言时重建；
  - `Cmd` 快捷键；关闭所有窗口不退出，点 Dock 图标重新打开窗口。
- **签名**：启用 hardened runtime，entitlements 见 `resources/entitlements.mac.plist`（JIT、原生模块加载）。

## 签名与公证

正式发布由 `.github/workflows/release.yml` 负责：推送 `v*` 标签后，在 macOS 和 Windows 上分别打包、跑冒烟测试，并以草稿形式发布到 GitHub Releases。

在仓库 Settings → Secrets 中配置（都是可选的，缺少时仍会出包，只是未签名）：

| 机密 | 用途 |
| --- | --- |
| `MAC_CSC_LINK` / `MAC_CSC_KEY_PASSWORD` | Developer ID Application 证书（.p12 的 base64）和密码。缺少时产出 ad-hoc 签名的内测包 |
| `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` | 三项齐全时，electron-builder 签名后自动公证并装订票据 |
| `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` | Windows 代码签名证书。缺少时首次运行会出现 SmartScreen 提示 |

### 没有证书时如何测试

不需要任何证书就能拿到可用的安装包：

1. 把仓库推到 GitHub，打开 Actions → Release → Run workflow。
2. 等 macOS 和 Windows 两个任务跑完（verify、打包、安装包冒烟测试都会执行）。
3. 在本次运行页面底部下载产物 `huaye-agent-macOS`（dmg / zip）和 `huaye-agent-Windows`（exe）。
4. 安装后首次打开：
   - **macOS**（ad-hoc 签名，未公证）：
     - 在「应用程序」里右键点击 HuaYe Agent →「打开」→ 再点「打开」；
     - 如果提示「已损坏」，执行 `xattr -dr com.apple.quarantine "/Applications/HuaYe Agent.app"`；
     - macOS 15 起右键打开不再有效，需到「系统设置 → 隐私与安全性」底部点「仍要打开」。
   - **Windows**（未签名）：SmartScreen 提示时点「更多信息 → 仍要运行」。

未签名包的功能与签名包完全相同，区别只在首次打开时的系统提示，以及 mac 上不能公证。

**更省事的办法：直接用 CI 的测试包。** 每次推送到 `main`，CI 在安装包冒烟测试通过后会保留两个免安装的测试包（保留 14 天）：

- `huaye-agent-test-build-macos`：解压两次得到 `HuaYe Agent.app`（Apple Silicon），拖进「应用程序」后按上面的 macOS 步骤打开；
- `huaye-agent-test-build-windows`：解压后直接运行 `HuaYe Agent.exe`。

在 Actions → CI → 最近一次 main 上的运行页面底部下载。测试包没有配置更新源，检查更新会提示失败，不影响使用。

## 自动更新

- **工作方式**：由 `UpdateService`（electron-updater，generic 源）负责，只在安装包中启用。
  - 启动 10 秒后检查一次，之后每 6 小时检查一次。
  - 发现新版本会在后台下载，下载完成后提示「重启并更新」，用户点击后才会安装。
- **已验证的完整链路**（Windows）：
  - 静默安装 0.1.0 → 本地更新源提供真实构建的 0.1.1 → 应用内检查、下载并显示「新版本 0.1.1 已就绪」；
  - 点「重启并更新」→ 静默安装 → 应用自动重新打开，版本变为 0.1.1。
  - 下载时会使用 blockmap 做差分下载。
- **更新源地址**（`release.yml` 打包时决定）：
  - **默认：GitHub Releases，不需要服务器。** 未设置 `HUAYE_UPDATE_URL` 时，`scripts/use-github-updates.mjs` 把更新源改为本仓库的 Releases，安装包会读取其中的 `latest*.yml`。
    - 条件一：仓库是**公开**的。私有仓库需要令牌，不应打进安装包。
    - 条件二：Release 已从草稿**正式发布**，草稿对更新程序不可见。
  - **自建服务器**：在仓库 Variables 中设置 `HUAYE_UPDATE_URL`（如 `https://updates.example.com`），`release.yml` 会以 `-c.publish.url=$HUAYE_UPDATE_URL/${os}` 写进安装包。把 Release 中的 `latest*.yml`、安装包和 `.blockmap` 上传到对应系统的目录（`win/`、`mac/`）即可，各架构共用一个目录。
    - 地址里**不能带 `${arch}`**。带了之后每个架构的安装包各有一份更新配置，electron-builder 给它们各写一次 `latest*.yml`，写到同一个文件，最后写的架构胜出。2026-12-30 实测 0.3.1：清单只指向 `…-arm64-setup.exe`，x64 用户会下载到 arm64 的安装包。原来的配置就是这样，已改掉。
    - 共用目录时清单合并成一份，列出合并安装包和各架构的安装包。更新程序（electron-updater 6.8）优先选文件名里带本机架构的那个，没有就用第一个（合并安装包）；macOS 上按架构挑 zip。
    - `scripts/check-update-manifest.mjs` 现在会检查目录里的每个安装包（`-setup.exe`、`-mac.zip`）都被清单引用，清单被另一个架构覆盖时发布流程会失败。
    - 2026-12-30 实测（Windows x64）：在本机起一个只监听 127.0.0.1 的更新服务器，放上重新打包的产物并把清单的版本号改高，打包出来的 x64 程序检查更新后下载的是 x64 安装包，缓存里的文件与它逐字节一致，界面显示「重启并更新」，程序没有自己安装。换回修之前的清单，同一个程序下载的是 arm64 安装包。
    - 没有验证的：真的点「重启并更新」之后的安装；arm64 机器上的选包；macOS 的清单（同一机制，要等 CI 在 macOS 上打包时由检查脚本确认）；真实的更新服务器从来没有部署过。
  - **本地打包**（`pnpm dist`）用 `electron-builder.yml` 中的占位地址（`.invalid` 域名，永远解析不到），检查更新会显示「无法连接更新服务器」，不影响使用。
- **联调**：设置环境变量 `HUAYE_UPDATE_URL=http://127.0.0.1:<port>/`，用任意静态文件服务器托管上述文件。
