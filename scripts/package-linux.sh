#!/usr/bin/env bash
# Linux 服务端包：模块 jar + 前端 + start-server.sh（目标机需 JDK 25+）。
#
# 这是 scripts/package.ps1 -Target Linux 的 Linux 侧对应实现：那份脚本只能在
# Windows 上跑（PowerShell + Start-Process），CI 的 ubuntu runner 用不了；
# 两边产出的包目录结构、文件名、README 占位替换必须完全一致，改一处要同步另一处。
#
# 用法：
#   scripts/package-linux.sh              # 构建 jar 与前端后打包
#   scripts/package-linux.sh --skip-jars # 复用各模块 target/*.jar（调试打包流程用）
#
# 产物：scripts/out/secs-sim-server-<版本>-linux.tar.gz
#
# 为什么是 tar.gz 而不是 zip：Linux 目标机上 tar 一定存在，unzip 未必；
# 且 tar 能保留 start-server.sh 的可执行位（zip 需要额外处理权限）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE="$ROOT/secs-simulator-service"
UI="$ROOT/secs-simulator-ui"
OUT="$ROOT/scripts/out"

SKIP_JARS=0
for arg in "$@"; do
  case "$arg" in
    --skip-jars) SKIP_JARS=1 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

# 解释器：Ubuntu/macOS 是 python3；Windows 的 Git Bash 里 python 才是真解释器
# （python3 常被应用商店的占位程序顶掉，一调就报 "Python was not found"）。
PY=""
for candidate in python3 python; do
  if command -v "$candidate" >/dev/null 2>&1 \
     && "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)' >/dev/null 2>&1; then
    PY="$candidate"
    break
  fi
done
if [ -z "$PY" ]; then
  echo '找不到可用的 Python 3（用来解析 pom.xml / 改写 README 占位符）' >&2
  exit 1
fi

# 版本只有一个来源：secs-simulator-service/pom.xml 的顶层 project/version。
# 用 XML 解析而不是 grep：顶层 <version> 之前还有 <parent> 段，取第一个会拿错。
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

# 版本号也要和 npm 包对得上，否则发出去的包自述版本是旧的。
# （pom / BuildInfo / tauri.conf / Cargo.toml 由 CI 的版本校验任务统一核对）
for pkg in "$UI/package.json" "$ROOT/secs-simulator-gui/package.json"; do
  pkg_version="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["version"])' "$pkg")"
  if [ "$pkg_version" != "$version" ]; then
    echo "版本不一致: $pkg=$pkg_version, pom.xml=$version" >&2
    exit 1
  fi
done

# ---- 模块 jar ----
modules=(secs-cli secs-runtime secs-api-http secs-app secs-store secs-core secs-protocol secs-json)

if [ "$SKIP_JARS" -eq 0 ]; then
  echo '--- maven package ---'
  ( cd "$SERVICE" && mvn -B -q -DskipTests package )
fi

for module in "${modules[@]}"; do
  jar="$SERVICE/$module/target/$module-$version.jar"
  if [ ! -f "$jar" ]; then
    echo "缺少 $module-$version.jar（先构建，或去掉 --skip-jars）" >&2
    exit 1
  fi
done

# ---- 前端产物（服务端 --web-root 同源托管）----
if [ ! -f "$UI/dist/index.html" ]; then
  echo '--- build frontend ---'
  ( cd "$UI" && npm ci --no-fund --no-audit && npm run build )
fi
if [ ! -f "$UI/dist/index.html" ]; then
  echo "缺少前端产物: $UI/dist/index.html" >&2
  exit 1
fi

# ---- sqlite-jdbc：唯一 JNI 依赖 ----
# 版本从 pom 的 dependencyManagement 取，不写死；改了依赖版本这里自动跟上。
sqlite_version="$("$PY" - "$SERVICE/pom.xml" <<'PY'
import sys
import xml.etree.ElementTree as ET

POM = '{http://maven.apache.org/POM/4.0.0}'
root = ET.parse(sys.argv[1]).getroot()
for dep in root.iter(POM + 'dependency'):
    artifact = dep.find(POM + 'artifactId')
    if artifact is not None and (artifact.text or '').strip() == 'sqlite-jdbc':
        version = dep.find(POM + 'version')
        if version is None or not (version.text or '').strip():
            sys.exit('sqlite-jdbc 缺少版本号（dependencyManagement 被改动了？）')
        print(version.text.strip())
        break
else:
    sys.exit('pom.xml 里找不到 sqlite-jdbc 的版本号（依赖管理段被改动了？）')
PY
)"

# Maven 本地仓库不能写死 ~/.m2/repository：很多机器在 settings.xml 里
# 把 localRepository 指到别处，写死会报"缺 jar"而那个 jar 明明已经装好了。
#
# 不加 -o：CI 的本地仓库是干净的，maven-help-plugin 只有真跑过 help:evaluate
# 才会存在，离线解析会直接失败。失败也不能把脚本带走——set -e 遇上
# "mvn ... 2>/dev/null | tr | tail" 的 pipefail 会变成**无任何输出**的 exit 1
# （v3.5.5 第一次发版就是这样红在 Linux 包里），探测不到就落回默认路径。
maven_repo="${MAVEN_REPO:-}"
if [ -z "$maven_repo" ]; then
  maven_repo="$( { cd "$SERVICE" && mvn -B -q help:evaluate \
      '-Dexpression=settings.localRepository' '-DforceStdout' 2>/dev/null || true; } \
      | tr -d '\r' | tail -n 1 )"
fi
if [ -z "$maven_repo" ] || [ ! -d "$maven_repo" ]; then
  maven_repo="$HOME/.m2/repository"
fi
sqlite_jar="$maven_repo/org/xerial/sqlite-jdbc/$sqlite_version/sqlite-jdbc-$sqlite_version.jar"
if [ ! -f "$sqlite_jar" ]; then
  echo "缺少 sqlite-jdbc-$sqlite_version.jar（先 mvn package 拉取依赖；查找路径: $maven_repo）" >&2
  exit 1
fi

# ---- 组装 ----
stage="$OUT/secs-sim-server-$version-linux"
rm -rf "$stage"
mkdir -p "$stage/web" "$stage/thirdparty" "$stage/native"

for module in "${modules[@]}"; do
  # 目标名去掉版本号：start-server.sh 的 classpath 按 <module>.jar 引用，升级换版本不用改脚本
  cp "$SERVICE/$module/target/$module-$version.jar" "$stage/$module.jar"
done
cp "$sqlite_jar" "$stage/thirdparty/sqlite-jdbc.jar"

# 平台 .so 随包发布：JVM 下由 sqlite-jdbc 自解压，这份给排障/替换用。
# 用 Python 的 zipfile 而不是 unzip：runner 镜像不保证装了 unzip，
# 而 python 已经在上面用来解析 pom 了。
"$PY" - "$sqlite_jar" "$stage/native/libsqlitejdbc.so" "$sqlite_version" <<'PY'
import sys
import zipfile

jar, target, version = sys.argv[1], sys.argv[2], sys.argv[3]
entry = 'org/sqlite/native/Linux/x86_64/libsqlitejdbc.so'
with zipfile.ZipFile(jar) as archive:
    try:
        data = archive.read(entry)
    except KeyError:
        sys.exit(f'sqlite-jdbc jar 里没有 Linux 本地库（版本 {version}）')
with open(target, 'wb') as handle:
    handle.write(data)
PY

cp -R "$UI/dist/." "$stage/web/"
cp "$SERVICE/scripts/packaging/start-server.sh" "$stage/"
cp "$SERVICE/scripts/packaging/README-linux.txt" "$stage/README.txt"

# 配置格式说明随包发布。文件名带 schema 版本，升版（v7 → v8）时这里必须跟着改：
# 漏改的话前面全绿，最后一步 cp 才报"找不到 schema-v8.md"，白等一次打包。
schema_doc="$ROOT/docs/guides/schema-v7.md"
if [ ! -f "$schema_doc" ]; then
  echo "缺少配置格式说明: $schema_doc（docs/guides 里现有: $(ls "$ROOT/docs/guides" | tr '\n' ' ')）" >&2
  exit 1
fi
cp "$schema_doc" "$stage/docs-schema-v7.md"

echo "$version" > "$stage/VERSION"
# README 里的 <版本> 占位符：发出去的包第一行就该是真实版本
"$PY" - "$stage/README.txt" "$version" <<'PY'
import sys

path, version = sys.argv[1], sys.argv[2]
with open(path, encoding='utf-8') as handle:
    text = handle.read()
with open(path, 'w', encoding='utf-8', newline='\n') as handle:
    handle.write(text.replace('<版本>', version))
PY

chmod +x "$stage/start-server.sh"

# bash 语法自检：语法错的启动脚本只会在目标机上暴露，那已经是"包发出去之后"了
bash -n "$stage/start-server.sh"
echo 'start-server.sh syntax check OK'

# ---- 打包 ----
tarball="$OUT/secs-sim-server-$version-linux.tar.gz"
rm -f "$tarball"

# 用 Python 的 tarfile 而不是 shell 的 tar：
# Windows 的 NTFS 不保存 Unix 权限位，`chmod +x` 在那边是空操作，
# 打出来的归档里 start-server.sh 是 -rw-r--r--，目标机上 ./start-server.sh
# 直接 Permission denied。tarfile 的 TarInfo.mode 是**写进归档头**的值，
# 与宿主文件系统无关，两个平台（Windows 本地 / CI 的 ubuntu）产出完全一致。
"$PY" - "$OUT" "$(basename "$stage")" "$tarball" <<'PY'
import os
import tarfile
import sys

out_dir, stage_name, tarball = sys.argv[1], sys.argv[2], sys.argv[3]
stage = os.path.join(out_dir, stage_name)

# 归档内需要可执行位的文件（其余保持 644）
EXECUTABLE = {f'{stage_name}/start-server.sh'}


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

# 归档自检：确认可执行位与关键文件在归档里真的存在（tar 参数写错时最容易静默丢）。
# 先把清单落到文件再 grep：`tar | grep -q` 里 grep 一命中就退出，tar 收到 SIGPIPE
# 返回 141，配合 pipefail 会让这条检查把好包判成坏包。
listing="$(mktemp)"
trap 'rm -f "$listing"' EXIT
tar -tzvf "$tarball" > "$listing"

grep -qE 'start-server\.sh$' "$listing" || {
  echo '归档结构异常：缺少 start-server.sh' >&2
  exit 1
}
grep -qE 'web/index\.html$' "$listing" || {
  echo '归档结构异常：缺少 web/index.html' >&2
  exit 1
}
grep -E 'start-server\.sh$' "$listing" | grep -q '^-rwx' || {
  echo '归档结构异常：start-server.sh 缺少可执行位' >&2
  exit 1
}
echo 'archive OK（start-server.sh 可执行 + web/index.html 存在）'
