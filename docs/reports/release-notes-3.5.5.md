# 3.5.5 发布说明

发布日期：2026-12-05
类型：补发版（修掉 3.5.4 流水线上的阻断失败，产物内容与 3.5.4 一致）

3.5.4 的代码本身没问题，问题在**门禁用例只在 Windows 上跑得通**：tag `v3.5.4`
推送后，CI 与 Release 的前端 job 同时变红，Release 里后续的 Windows 安装程序、
Linux 包、发布 Release 三个 job 全部 skipped，所以 3.5.4 没有产物。

第一次重发（`v3.5.5`）又暴露出第二个跨线程时序用例（Release 的后端测试在 ubuntu
runner 上偶发失败）与 Linux 打包脚本的静默退出。三处都修好后重新发版（`v3.5.5`
的 tag 移到修好的提交上，`v3.5.4` 的 tag 不动、也不删）。

## 一、故障一：样式令牌用例的路径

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

## 二、修复一

只剥盘符前那一个斜杠，其余平台原样保留：

```ts
const root = new URL('.', import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, '');
```

两种平台的取值都验证过：Windows 仍得 `E:/ai/...`，Linux 保持 `/home/...`。
用例本身断言的内容（每个 `var(--x)` 都得在令牌表里找得到、深色模式下不写死兜底色）
没有放宽。

## 三、故障二：ACK 异步失败用例的台账顺序

`v3.5.5` 第一次推送时，Release 的后端测试在 ubuntu runner 上偶发失败：

```
PlanExecutorTest.ackQueueSendErrorGoesToErrorSink:393 expected: <SENT> but was: <FAILED>
```

用例断言台账第 0 行是入队的 `SENT`、第 1 行是异步失败的 `FAILED`。但这两行来自
不同的线程：`SENT` 由发送线程在 `execute()` 返回前提交，`FAILED` 由 ACK 队列线程
在发送抛错后提交。ACK 线程足够快时，失败行会先落，顺序就反过来——CI 的 runner
比本地快，所以只在 CI 上暴露。

**修复**：断言改为"两行都在、内容各自正确"，不再按下标取行——`SENT` 行沿用原幂等键、
`FAILED` 行带 `|ack|seq` 键，fire 计数按集合比对。两行的先后不是代码能保证的契约，
不该写进断言。同一用例重复跑 5 轮全过。

## 四、故障三：Linux 打包脚本无声退出

放到 CI 上第一次真正跑通「Linux 包」这一步时，`scripts/package-linux.sh` 在
`--- maven package ---` 之后一声不响地以 exit 1 结束，日志里既没有 Maven 的
`[ERROR]` 也没有脚本自己的提示。

根因在探测 Maven 本地仓库的那一行：

```bash
maven_repo="$( cd "$SERVICE" && mvn -B -q -o help:evaluate \
    '-Dexpression=settings.localRepository' '-DforceStdout' 2>/dev/null | tr -d '\r' | tail -n 1 )"
```

三个条件叠在一起就成了"静默失败"：`-o`（离线）在干净的 CI 本地仓库里解析不到
`maven-help-plugin`；`2>/dev/null` 吃掉了错误信息；`set -e` + `pipefail` 让整条
管道一失败就退出。本地机器早就有这个插件，所以从没复现过。

**修复**：去掉 `-o`，并给命令加 `|| true`——探测不到就落回默认的
`$HOME/.m2/repository`（紧随其后的判空逻辑本来就处理这种情况），不再让探测失败
把整个打包带走。

## 五、故障四：T7 用例把连接重置当成"还没关闭"

同一轮重发里，Windows runner 上的后端测试又红了一条：

```
HsmsSsIntegrationTest.silentPreSelectPeerIsDroppedByT7:249->awaitCondition:86
  condition not met within 8000 ms
```

用例要验证「预选阶段一言不发的对端会被 T7 踢掉」，判定方式是裸
`client.getInputStream().read() < 0`（读到 EOF）。两个问题：

- 裸 `read()` 会一直阻塞，`awaitCondition` 的 8 秒预算实际上轮不到检查；
- Windows 上被动侧关闭连接偶发发 RST 而不是 FIN，此时 `read()` 抛
  `SocketException` 而不是返回 -1，被 `catch (IOException) { return false; }`
  判成"还没关"，于是一直空转到超时。

**修复**：抽成 `peerClosed(Socket)`——`SO_TIMEOUT` 300ms 让轮询能看截止时间，
EOF 与连接重置都算"已关闭"。同一文件里另外两处同样的写法
（超长报文、短帧）一并改掉，它们只是这次没被抽中。

## 六、升级须知

- 配置文件格式、数据库 schema、HTTP API 形状与 3.5.4 **完全一致**，无迁移动作。
- 从 3.5.3 升级的用户，3.5.4 说明里的行为变更（413 状态码、跨站写 403、
  保存期校验收紧、事件台账裁剪、512 并发门等）在这一版同样生效，见
  [3.5.4 发布说明](release-notes-3.5.4.md)。

## 七、验证

| 检查 | 结果 |
|---|---|
| 目标用例 `tokens.test.ts` | Windows 通过；Linux 路径规则用同一正则离线核对 |
| 目标用例 `PlanExecutorTest` | 重复 5 轮全过 |
| 前端 `tsc --noEmit` | 通过 |
| 前端文案门禁 `check-ui-words.ps1` | 通过（145 文件 / 7459 条文案） |
| 前端 Vitest | 57 文件 / 365 用例全过 |
| 后端 `mvn -B test` | 全部模块 BUILD SUCCESS（含 `secs-protocol` 68 用例） |
| `scripts/package-linux.sh` | `bash -n` 语法通过；实际打包由 CI 的两个 Linux 包产物验证 |
| 版本一致性（9 个 pom / BuildInfo / 两个 package.json+lock / tauri.conf.json / Cargo.toml+lock） | 全部 3.5.5 |

## 八、产物

| 产物 | 平台 | 目标机要求 |
|---|---|---|
| `SECS Simulator_3.5.5_x64-setup.exe` | Windows | 无（前端内嵌 + 原生 `secs-sim.exe`） |
| `secs-sim-server-3.5.5-linux.tar.gz` | Linux | 需 JDK 25+ |
| `secs-sim-3.5.5-linux-x64.tar.gz` | Linux | **无需 JDK**（自包含原生可执行文件） |

由 `.github/workflows/release.yml` 在推送 tag `v3.5.5` 后自动构建并挂到同一个
GitHub Release。重发/补包用 `workflow_dispatch` 并填 tag，不必删 tag 重推。
