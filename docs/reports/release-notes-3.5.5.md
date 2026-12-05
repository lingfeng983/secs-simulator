# 3.5.5 发布说明

发布日期：2026-12-05
类型：补发版（修掉 3.5.4 流水线上的阻断失败，产物内容与 3.5.4 一致）

3.5.4 的代码本身没问题，问题在**门禁用例只在 Windows 上跑得通**：tag `v3.5.4`
推送后，CI 与 Release 的前端 job 同时变红，Release 里后续的 Windows 安装程序、
Linux 包、发布 Release 三个 job 全部 skipped，所以 3.5.4 没有产物。这一版把该用例
修好后按同一份代码重新发版，版本号递增到 3.5.5（`v3.5.4` 这个 tag 已被失败记录占用，
不删 tag 重推）。

## 一、故障原因

失败用例是 `secs-simulator-ui/src/styles/tokens.test.ts` 的两条样式令牌检查，
报错：

```
Error: ENOENT: no such file or directory,
  scandir 'home/runner/work/secs-simulator/secs-simulator/secs-simulator-ui/src/styles/'
```

路径开头少了 `/`。根因在取目录的一行：

```ts
const root = new URL('.', import.meta.url).pathname.replace(/^\//, '');
```

`URL#pathname` 在两个平台上的形态不同：

| 平台 | `pathname` | 无条件剥掉开头 `/` 之后 |
|---|---|---|
| Windows | `/E:/ai/secs-simulator/.../src/styles/` | `E:/ai/...`（合法盘符路径，能跑） |
| Linux | `/home/runner/work/.../src/styles/` | `home/runner/...`（变成相对路径，找不到） |

这段"剥掉开头斜杠"本意是处理 Windows 盘符前的多余斜杠，却把 Linux 的绝对路径
一起改成了相对路径。本地是 Windows，所以一直是绿的；CI 的 ubuntu runner 必挂。

## 二、修复

只剥盘符前那一个斜杠，其余平台原样保留：

```ts
const root = new URL('.', import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, '');
```

两种平台的取值都验证过：Windows 仍得 `E:/ai/...`，Linux 保持 `/home/...`。
用例本身断言的内容（每个 `var(--x)` 都得在令牌表里找得到、深色模式下不写死兜底色）
没有放宽。

## 三、升级须知

- 配置文件格式、数据库 schema、HTTP API 形状与 3.5.4 **完全一致**，无迁移动作。
- 从 3.5.3 升级的用户，3.5.4 说明里的行为变更（413 状态码、跨站写 403、
  保存期校验收紧、事件台账裁剪、512 并发门等）在这一版同样生效，见
  [3.5.4 发布说明](release-notes-3.5.4.md)。

## 四、验证

| 检查 | 结果 |
|---|---|
| 目标用例 `tokens.test.ts` | Windows 通过；Linux 路径规则用同一正则离线核对 |
| 前端 `tsc --noEmit` | 通过 |
| 前端文案门禁 `check-ui-words.ps1` | 通过（145 文件 / 7459 条文案） |
| 前端 Vitest | 57 文件 / 365 用例全过 |
| 版本一致性（9 个 pom / BuildInfo / 两个 package.json+lock / tauri.conf.json / Cargo.toml+lock） | 全部 3.5.5 |

## 五、产物

| 产物 | 平台 | 目标机要求 |
|---|---|---|
| `SECS Simulator_3.5.5_x64-setup.exe` | Windows | 无（前端内嵌 + 原生 `secs-sim.exe`） |
| `secs-sim-server-3.5.5-linux.tar.gz` | Linux | 需 JDK 25+ |
| `secs-sim-3.5.5-linux-x64.tar.gz` | Linux | **无需 JDK**（自包含原生可执行文件） |

由 `.github/workflows/release.yml` 在推送 tag `v3.5.5` 后自动构建并挂到同一个
GitHub Release。重发/补包用 `workflow_dispatch` 并填 tag，不必删 tag 重推。
