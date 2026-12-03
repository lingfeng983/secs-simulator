#!/usr/bin/env bash
# Linux 原生包：GraalVM native-image 打出的 secs-sim 可执行文件 + 前端 + 启动脚本。
#
# 与 scripts/package-linux.sh（JVM 形态，目标机需 JDK 25+）的区别：
#   这份**不需要目标机装 JDK**——secs-sim 是自包含的可执行文件。
#   代价是包大（原生镜像通常 50-100 MB）、且只能在与构建机同架构的机器上跑。
#
# 前置：secs-simulator-service/secs-cli/target/secs-sim 已经由
#   mvn -Pnative -pl secs-cli -am -DskipTests package
# 构建出来（CI 里由 .github/workflows/release.yml 的 linux 任务负责）。
#
# 产物：scripts/out/secs-sim-<版本>-linux-x64.tar.gz
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE="$ROOT/secs-simulator-service"
UI="$ROOT/secs-simulator-ui"
OUT="$ROOT/scripts/out"
# 不用 $BIN 变量接路径：Git Bash（MSYS）会在展开时把不存在的 `secs-sim`
# 自动补成同目录的 `secs-sim.exe`，于是"Linux 原生包"里装进了 MZ 头的
# Windows 程序——包打得出来、上传成功、用户下回去只看到
# "cannot execute binary file"，而 CI 的 ubuntu 腿复现不了。
BIN_DIR="$SERVICE/secs-cli/target"
BIN_NAME="secs-sim"

PY=""
for candidate in python3 python; do
  if command -v "$candidate" >/dev/null 2>&1 \
     && "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)' >/dev/null 2>&1; then
    PY="$candidate"
    break
  fi
done
if [ -z "$PY" ]; then
  echo '找不到可用的 Python 3（用来解析 pom.xml 的版本号）' >&2
  exit 1
fi

# 存在性 + 架构校验都交给 Python：它按字面量打开文件，不做 MSYS 路径改写。
"$PY" - "$BIN_DIR" "$BIN_NAME" <<'PY'
import os
import sys
from pathlib import Path

bin_dir, bin_name = sys.argv[1], sys.argv[2]
path = Path(bin_dir) / bin_name

# 目录里如果只有 .exe 变体（Windows 构建残留），先把话说清楚——
# 不能拿它冒充 Linux 原生包。
if not path.is_file():
    variants = sorted(p.name for p in Path(bin_dir).glob(f'{bin_name}*')) if Path(bin_dir).is_dir() else []
    print(f'缺少原生可执行文件: {path}', file=sys.stderr)
    if variants:
        print(f'目录里现有: {", ".join(variants)}', file=sys.stderr)
    print('先运行: (cd secs-simulator-service && mvn -Pnative -pl secs-cli -am -DskipTests package)',
          file=sys.stderr)
    sys.exit(1)

magic = path.read_bytes()[:4]
if magic != b'\x7fELF':
    print(f'不是 Linux 可执行文件（ELF 魔数应为 7f454c46，实际 {magic.hex()}）: {path}',
          file=sys.stderr)
    print('这份脚本只能在 Linux 上打 Linux 原生包；在 Windows 上请用 scripts/package.ps1 -Target Windows。',
          file=sys.stderr)
    sys.exit(1)
PY

version="$("$PY" - "$SERVICE/pom.xml" <<'PY'
import sys
import xml.etree.ElementTree as ET

root = ET.parse(sys.argv[1]).getroot()
version = root.find('{http://maven.apache.org/POM/4.0.0}version')
if version is None or not (version.text or '').strip():
    sys.exit('无法从 pom.xml 读到顶层 project/version')
print(version.text.strip())
PY
)"
echo "--- version: $version ---"

if [ ! -f "$UI/dist/index.html" ]; then
  echo "缺少前端产物: $UI/dist/index.html（先 npm run build）" >&2
  exit 1
fi

# 架构名进包名：原生镜像绑死构建架构，x64 的包在 arm64 上跑不了，
# 文件名不带架构时用户只会在目标机上看到 "cannot execute binary file"。
arch="$(uname -m)"
case "$arch" in
  x86_64|amd64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "未知架构: $arch" >&2; exit 1 ;;
esac

stage="$OUT/secs-sim-$version-linux-$arch"
rm -rf "$stage"
mkdir -p "$stage/web"

# 用 Python 复制而不是 cp：Git Bash（MSYS）会给 cp 的目标自动补 .exe 后缀，
# 于是包里的可执行文件叫 secs-sim.exe，而 start-server.sh 找的是 ./secs-sim，
# 目标机上直接 "No such file or directory"——而包打得出来、上传成功。
# 这个坑在 Linux/CI 上不复现（那边是真 cp），只有 Windows 本地打 Linux 包才遇到。
"$PY" - "$BIN_DIR" "$BIN_NAME" "$stage" <<'PY'
import os
import shutil
import sys

bin_dir, bin_name, stage = sys.argv[1], sys.argv[2], sys.argv[3]
target = os.path.join(stage, 'secs-sim')
shutil.copyfile(os.path.join(bin_dir, bin_name), target)
# 用 os.chmod 而不是 shell 的 chmod：Git Bash 的 chmod 对无后缀文件
# 会被 MSYS 的路径补全吃掉，权限位落不到文件上，tar 里就变成 -rw-r--r--，
# 目标机上 ./start-server.sh 直接 Permission denied。
os.chmod(target, 0o755)
PY
chmod +x "$stage/secs-sim"
cp -R "$UI/dist/." "$stage/web/"
echo "$version" > "$stage/VERSION"

# 启动脚本随包生成而不是放仓库：它与"这份包是什么形态"强绑定，
# 单独存一份只会和 JVM 版的 start-server.sh 混淆。
cat > "$stage/start-server.sh" <<'SH'
#!/usr/bin/env bash
# 启动 Linux 服务端（原生形态，不需要 JDK）。
#
# 与 JVM 版的区别只有一处：这里直接跑包内的 secs-sim 可执行文件，
# 不再拼 classpath、不再找 java。
set -euo pipefail

PORT="${PORT:-8080}"
BIND="${BIND:-0.0.0.0}"
HSMS_PORT="${HSMS_PORT:-5000}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
WORK_DIR="${WORK_DIR:-$ROOT/work}"
WEB_ROOT="$ROOT/web"

while getopts "p:b:h:w:" opt; do
  case "$opt" in
    p) PORT="$OPTARG" ;;
    b) BIND="$OPTARG" ;;
    h) HSMS_PORT="$OPTARG" ;;
    w) WORK_DIR="$OPTARG" ;;
    *) echo "用法: start-server.sh [-p API端口] [-b 绑定地址] [-h HSMS端口] [-w 数据目录]" >&2; exit 2 ;;
  esac
done

mkdir -p "$WORK_DIR" "$WORK_DIR/logs"
LOG="$WORK_DIR/logs/server.out"

"$ROOT/secs-sim" \
  --mode=server --bind "$BIND" --port "$PORT" --hsms-port "$HSMS_PORT" \
  --web-root "$WEB_ROOT" --work-dir "$WORK_DIR" \
  >>"$LOG" 2>&1 &
SIM_PID=$!

trap 'kill "$SIM_PID" 2>/dev/null || true' EXIT

# 等握手文件（后端原子写入 <work-dir>/ready.txt），最多 60 秒
READY_FILE="$WORK_DIR/ready.txt"
rm -f "$READY_FILE"
for _ in $(seq 1 120); do
  if [ -s "$READY_FILE" ]; then
    break
  fi
  if ! kill -0 "$SIM_PID" 2>/dev/null; then
    echo "后端启动失败，最近日志：" >&2
    tail -n 50 "$LOG" >&2 || true
    exit 1
  fi
  sleep 0.5
done

if [ ! -s "$READY_FILE" ]; then
  echo "后端 60 秒内没有就绪，最近日志：" >&2
  tail -n 50 "$LOG" >&2 || true
  kill "$SIM_PID" 2>/dev/null || true
  exit 1
fi

API_PORT="$(grep -E '^http=' "$READY_FILE" | cut -d= -f2)"
HOST_NAME="$(hostname)"

echo ""
echo "API 地址: http://$HOST_NAME:${API_PORT:-$PORT}"
echo "HSMS 端口: $HSMS_PORT   数据目录: $WORK_DIR   日志: $LOG"
echo ""
echo "（Windows 端「连接」里填这个地址即可；内部工具直连，无需令牌）"
echo ""

wait "$SIM_PID"
SH

cat > "$stage/README.txt" <<'TXT'
SECS Simulator — Linux 服务端（原生可执行文件，__VERSION__）
==============================================================

这个包**不需要 JDK**：secs-sim 是自包含的原生可执行文件。

快速开始
--------
1. ./start-server.sh
   默认：API 端口 8080（绑 0.0.0.0）、HSMS 端口 5000、数据目录 ./work。
2. 控制台会打印 API 地址（http://<本机名>:8080）。
3. 在 Windows 机器上安装 SECS Simulator，打开后点右上角「连接」，
   填上面的地址保存即可（本机浏览器也可以直接打开这个地址用）。

常用参数（start-server.sh）
--------
    -p 8080          API 端口
    -b 0.0.0.0       绑定地址
    -h 5000          HSMS 端口（配置文件未指定端口时用）
    -w ./work        数据目录（配置库、运行态与日志）

直接跑可执行文件（排查启动问题时对照用）
--------
    ./secs-sim --mode=server --port 8080 --hsms-port 5000 \
      --web-root ./web --work-dir ./work

安全提示
--------
本工具不做鉴权：没有令牌、账号或登录，所有端点直连可调用。
start-server.sh 默认绑 0.0.0.0（内网工具全放行，见 ADR-0018）；需要收窄监听范围时用
防火墙/网段隔离或改绑定地址：

    ./start-server.sh -b 127.0.0.1

目录
--------
    secs-sim          原生可执行文件（后端 + 全部依赖）
    web/              前端静态资源（服务端托管，供浏览器直接打开）
    start-server.sh   启动脚本
    VERSION           版本号

数据
--------
work/          config.db（设备/模板配置库）、runtime.db（运行态）、ready.txt（启动握手）
               与 logs/（messages.jsonl / audit.jsonl）
首次启动会把内置的设备模板、主机模板与参数模板播种进 config.db（只补缺失项）。

故障排查
--------
- 提示 "cannot execute binary file" 或 "Exec format error"：包与机器架构不符
  （本包是 __ARCH__，用 uname -m 确认）。
- 提示 "Permission denied"：先 chmod +x ./secs-sim ./start-server.sh。
- Windows 端连不上：检查防火墙放行 API 端口；本机用
  curl http://127.0.0.1:8080/api/v1/health 自检。
TXT

# 占位符替换：版本号与架构写进 README，用户第一眼就能确认包对不对
"$PY" - "$stage/README.txt" "$version" "$arch" <<'PY'
import sys

path, version, arch = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, encoding='utf-8') as handle:
    text = handle.read()
with open(path, 'w', encoding='utf-8', newline='\n') as handle:
    handle.write(text.replace('__VERSION__', version).replace('__ARCH__', arch))
PY

chmod +x "$stage/secs-sim" "$stage/start-server.sh"

# 启动脚本语法自检：语法错的脚本只会在目标机上暴露，那已经是"包发出去之后"了
bash -n "$stage/start-server.sh"
echo 'start-server.sh syntax check OK'

# ---- 打包 ----
tarball="$OUT/secs-sim-$version-linux-$arch.tar.gz"
rm -f "$tarball"

# 用 Python 的 tarfile 而不是 shell 的 tar：
# Windows 的 NTFS 不保存 Unix 权限位，`chmod +x` 在那边是空操作，
# 打出来的归档里 secs-sim / start-server.sh 都是 -rw-r--r--，
# 目标机上 ./start-server.sh 直接 Permission denied。
# tarfile 的 TarInfo.mode 是**写进归档头**的值，与宿主文件系统无关，
# 所以两个平台（Windows 本地 / CI 的 ubuntu）产出的包权限完全一致。
"$PY" - "$OUT" "$(basename "$stage")" "$tarball" <<'PY'
import os
import tarfile
import sys

out_dir, stage_name, tarball = sys.argv[1], sys.argv[2], sys.argv[3]
stage = os.path.join(out_dir, stage_name)

# 归档内需要可执行位的文件（其余保持 644）
EXECUTABLE = {f'{stage_name}/secs-sim', f'{stage_name}/start-server.sh'}


def normalize(info):
    """把宿主权限换成归档内应有的权限，并清掉 uid/gid 与用户名。"""
    info.uid = info.gid = 0
    info.uname = info.gname = ''
    if info.isdir():
        info.mode = 0o755
    elif info.name in EXECUTABLE:
        info.mode = 0o755
    else:
        info.mode = 0o644
    return info


with tarfile.open(tarball, 'w:gz') as archive:
    archive.add(stage, arcname=stage_name, filter=normalize)
PY

echo ''
echo "package : $stage"
echo "tarball : $tarball ($(du -m "$tarball" | cut -f1) MB)"

# 归档自检：先把清单落到文件再 grep。
# `tar | grep -q` 里 grep 一命中就退出，tar 收到 SIGPIPE 返回 141，
# 配合 pipefail 会把好包判成坏包。
listing="$(mktemp)"
trap 'rm -f "$listing"' EXIT
tar -tzvf "$tarball" > "$listing"

for expected in 'secs-sim$' 'web/index\.html$' 'start-server\.sh$' 'VERSION$' 'README\.txt$'; do
  if ! grep -qE "$expected" "$listing"; then
    echo "归档结构异常：缺少 /$expected/" >&2
    exit 1
  fi
done
grep -E '/secs-sim$' "$listing" | grep -q '^-rwx' || {
  echo '归档结构异常：secs-sim 缺少可执行位' >&2
  exit 1
}
echo "archive OK（secs-sim 可执行 + web/index.html 存在 + 架构 $arch）"
