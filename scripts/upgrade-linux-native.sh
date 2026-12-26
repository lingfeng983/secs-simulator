#!/usr/bin/env bash
# Linux 服务端原地升级 / 回滚（原生包：自包含可执行文件，目标机不需要 JDK）。
#
# 用法：
#   bash scripts/upgrade-linux-native.sh --dir /opt/secs-sim                    # 升到最新版
#   bash scripts/upgrade-linux-native.sh --dir /opt/secs-sim --version 3.8.0    # 升到指定版本
#   bash scripts/upgrade-linux-native.sh --dir /opt/secs-sim --check            # 只看有没有新版本
#   bash scripts/upgrade-linux-native.sh --dir /opt/secs-sim --rollback         # 回到最近一次备份
#
# 做什么：
#   1. 查 GitHub Release，按本机架构挑 secs-sim-<版本>-linux-<arch>.tar.gz；
#   2. 下载到临时目录解包，自检（ELF 魔数、web/index.html、VERSION 与目标版本一致）；
#   3. 停服务（给了 --service 就用 systemd），把程序文件备份到 <dir>/.secs-sim-backups/<时间戳>/；
#   4. 只换程序文件（secs-sim / web / start-server.sh / VERSION / README.txt）——
#      work/ 下的配置库与运行态原封不动，数据不搬家；
#   5. 启服务并做健康检查；检查不过就自动回滚到刚才那份备份并退出 1。
#
# 为什么只换程序文件而不是整目录替换：整目录换会把 work/（config.db、runtime.db、日志）
# 一起换掉，升级失败时数据与程序一起回滚，出了问题更难查；只换程序文件时
# 「升级失败」与「数据完好」是两件独立的事。
#
# 回滚（--rollback）：把最近一次备份的程序文件换回来并重启；数据不动。
set -euo pipefail

DIR=""
VERSION="latest"
REPO="lingfeng983/secs-simulator"
SERVICE=""
HEALTH_URL=""
PORT="8080"
KEEP_BACKUPS=3
MODE="upgrade"

usage() {
  cat <<'USAGE'
用法: upgrade-linux-native.sh --dir <安装目录> [选项]

  --dir DIR            安装目录（含 secs-sim、web/、start-server.sh、work/）——必填
  --version V|latest   目标版本，默认 latest
  --repo owner/name    GitHub 仓库，默认 lingfeng983/secs-simulator
  --service UNIT       systemd 单元名；给了就停它再启它
  --health-url URL     升级后自检地址，默认 http://127.0.0.1:<port>/api/v1/health
  --port N             健康检查用的 API 端口，默认 8080
  --keep-backups N     保留几份备份，默认 3
  --check              只查有没有新版本，不动任何文件
  --rollback           回滚到最近一次备份
  -h, --help           显示这段说明
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --repo) REPO="${2:-}"; shift 2 ;;
    --service) SERVICE="${2:-}"; shift 2 ;;
    --health-url) HEALTH_URL="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --keep-backups) KEEP_BACKUPS="${2:-}"; shift 2 ;;
    --check) MODE="check"; shift ;;
    --rollback) MODE="rollback"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ -z "$DIR" ]; then
  echo '缺少 --dir：告诉脚本装在哪' >&2
  usage >&2
  exit 2
fi
if [ ! -f "$DIR/secs-sim" ]; then
  echo "安装目录里没有 secs-sim: $DIR" >&2
  exit 1
fi

BACKUP_ROOT="$DIR/.secs-sim-backups"
# 程序文件：升级只动这些，work/ 与其他文件原样留着
PROGRAM_FILES=(secs-sim web start-server.sh VERSION README.txt)

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "未知架构: $ARCH" >&2; exit 1 ;;
esac

current_version() {
  if [ -f "$DIR/VERSION" ]; then
    tr -d '[:space:]' < "$DIR/VERSION"
  else
    echo '未知'
  fi
}

download() {
  # $1 地址 $2 目标文件
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$2" "$1"
  else
    echo '需要 curl 或 wget' >&2
    exit 1
  fi
}

latest_version() {
  # 只取 tag_name：解析不依赖 jq（目标机未必装了）
  local json tag
  json="$(download "https://api.github.com/repos/$REPO/releases/latest" /dev/stdout)"
  tag="$(printf '%s' "$json" | tr -d '\n' \
    | grep -o '"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 \
    | sed -E 's/.*"([^"]*)"$/\1/')"
  if [ -z "$tag" ]; then
    echo '读不到最新版本（GitHub 不可达或仓库没有发布）' >&2
    exit 1
  fi
  printf '%s' "${tag#v}"
}

stop_service() {
  if [ -n "$SERVICE" ]; then
    echo "--- 停止服务 $SERVICE ---"
    systemctl stop "$SERVICE"
  fi
}

start_service() {
  if [ -n "$SERVICE" ]; then
    echo "--- 启动服务 $SERVICE ---"
    systemctl start "$SERVICE"
  else
    echo '未给 --service：进程由你自己重启（例：cd '"$DIR"' && ./start-server.sh）'
  fi
}

health_check() {
  local url="${HEALTH_URL:-http://127.0.0.1:$PORT/api/v1/health}"
  if [ -z "$SERVICE" ] && [ -z "$HEALTH_URL" ]; then
    echo '未给 --service 也未给 --health-url：跳过健康检查'
    return 0
  fi
  echo "--- 健康检查 $url ---"
  local i
  for i in $(seq 1 30); do
    if download "$url" /dev/null 2>/dev/null; then
      echo '健康检查通过'
      return 0
    fi
    sleep 1
  done
  echo '健康检查 30 秒内没有通过' >&2
  return 1
}

backup_program_files() {
  local stamp target
  stamp="$(date +%Y%m%d-%H%M%S)"
  target="$BACKUP_ROOT/$stamp"
  mkdir -p "$target"
  local item
  for item in "${PROGRAM_FILES[@]}"; do
    if [ -e "$DIR/$item" ]; then
      cp -a "$DIR/$item" "$target/"
    fi
  done
  printf '%s' "$target"
}

install_program_files() {
  # $1 新程序文件所在目录
  local source="$1" item
  for item in "${PROGRAM_FILES[@]}"; do
    rm -rf "$DIR/$item"
    if [ -e "$source/$item" ]; then
      cp -a "$source/$item" "$DIR/$item"
    fi
  done
  chmod +x "$DIR/secs-sim" 2>/dev/null || true
  chmod +x "$DIR/start-server.sh" 2>/dev/null || true
}

prune_backups() {
  [ -d "$BACKUP_ROOT" ] || return 0
  # 先把清单落到文件再处理：`find | sort | head` 里 head 一命中就退出，
  # find 收到 SIGPIPE 返回 141，配合 pipefail 会把"备份清理"判成失败。
  local listing count
  listing="$(mktemp)"
  find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d | sort > "$listing"
  count="$(wc -l < "$listing" | tr -d ' ')"
  if [ "$count" -le "$KEEP_BACKUPS" ]; then
    rm -f "$listing"
    return 0
  fi
  # 目录名是时间戳，字典序即时间序：删最旧的
  head -n "$((count - KEEP_BACKUPS))" "$listing" | while read -r old; do
    rm -rf "$old"
  done
  rm -f "$listing"
}

verify_staged() {
  # $1 解包后的目录 $2 目标版本
  local stage="$1" want="$2" magic
  if [ ! -f "$stage/secs-sim" ]; then
    echo "包里没有 secs-sim: $stage" >&2
    return 1
  fi
  magic="$(head -c 4 "$stage/secs-sim" | od -An -tx1 | tr -d ' \n')"
  if [ "$magic" != '7f454c46' ]; then
    echo "secs-sim 不是 Linux 可执行文件（ELF 魔数应为 7f454c46，实际 $magic）" >&2
    return 1
  fi
  if [ ! -f "$stage/web/index.html" ]; then
    echo "包里没有 web/index.html" >&2
    return 1
  fi
  if [ -f "$stage/VERSION" ] && [ "$(tr -d '[:space:]' < "$stage/VERSION")" != "$want" ]; then
    echo "包里的 VERSION 与目标版本不一致" >&2
    return 1
  fi
  return 0
}

restore_backup() {
  local backup="$1"
  echo "--- 回滚到 $backup ---"
  stop_service
  install_program_files "$backup"
  start_service
  health_check
}

CURRENT="$(current_version)"
echo "当前版本: $CURRENT   架构: $ARCH   目录: $DIR"

case "$MODE" in
  check)
    TARGET="$(latest_version)"
    echo "最新版本: $TARGET"
    if [ "$TARGET" = "$CURRENT" ]; then
      echo '已是最新'
    else
      echo "有新版本：$CURRENT → $TARGET"
    fi
    exit 0
    ;;
  rollback)
    if [ ! -d "$BACKUP_ROOT" ]; then
      echo "没有可用的备份: $BACKUP_ROOT" >&2
      exit 1
    fi
    LATEST_BACKUP="$(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d | sort | tail -n 1)"
    if [ -z "$LATEST_BACKUP" ] || [ ! -f "$LATEST_BACKUP/secs-sim" ]; then
      echo "最近一次备份不完整: ${LATEST_BACKUP:-无}" >&2
      exit 1
    fi
    restore_backup "$LATEST_BACKUP" || {
      echo "已回滚到 $LATEST_BACKUP，但健康检查仍未通过，请手动检查服务状态" >&2
      exit 1
    }
    echo "已回滚到 $(tr -d '[:space:]' < "$DIR/VERSION" 2>/dev/null || echo 未知)"
    exit 0
    ;;
esac

if [ "$VERSION" = 'latest' ]; then
  TARGET="$(latest_version)"
else
  TARGET="${VERSION#v}"
fi
echo "目标版本: $TARGET"

if [ "$TARGET" = "$CURRENT" ]; then
  echo '已是该版本，无需升级'
  exit 0
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
ASSET="secs-sim-$TARGET-linux-$ARCH.tar.gz"
URL="https://github.com/$REPO/releases/download/v$TARGET/$ASSET"
echo "--- 下载 $URL ---"
download "$URL" "$WORK/$ASSET"

STAGE="$WORK/stage"
mkdir -p "$STAGE"
tar -xzf "$WORK/$ASSET" -C "$STAGE"
# 包内顶层目录名与包名一致（去掉 .tar.gz）
STAGED="$STAGE/secs-sim-$TARGET-linux-$ARCH"
if [ ! -d "$STAGED" ]; then
  echo "包结构与预期不符（缺少 secs-sim-$TARGET-linux-$ARCH/）" >&2
  exit 1
fi
verify_staged "$STAGED" "$TARGET"
echo "sha256: $(sha256sum "$WORK/$ASSET" | cut -d' ' -f1)"

echo '--- 备份当前程序文件 ---'
BACKUP="$(backup_program_files)"
echo "备份: $BACKUP"

stop_service
echo '--- 安装新程序文件 ---'
install_program_files "$STAGED"
start_service

if health_check; then
  prune_backups
  echo ''
  echo "升级完成：$CURRENT → $TARGET"
  echo "回滚命令：bash $0 --dir $DIR --rollback"
  exit 0
fi

echo '升级后健康检查失败，自动回滚' >&2
if restore_backup "$BACKUP"; then
  echo "已自动回滚到 $CURRENT" >&2
else
  echo "自动回滚后仍未恢复，请手动检查：$BACKUP" >&2
fi
exit 1
