import { createHash } from 'node:crypto';
import { LINE_BREAKS, quoteLineArg, shellQuote } from './quote';

/**
 * 送到远程执行的 sh 代码。只用 POSIX 语法，要在 dash、bash、BusyBox ash 上都能跑；
 * 远程不需要预装任何东西，用到的外部命令见 REQUIRED_COMMANDS。
 */

/** 模板字符串会抢先解释美元符号加花括号，所以 sh 自己的参数展开写成带反斜杠的，这里再去掉 */
function sh(strings: TemplateStringsArray, ...values: string[]): string {
  return String.raw(strings, ...values).replaceAll('\\${', '${');
}

export const REQUIRED_COMMANDS = ['base64', 'find', 'stat', 'mv', 'rm', 'mkdir', 'cat', 'chmod'];

/** 找出用户的登录 shell，放进 S。ssh 会设好 SHELL；wsl.exe -e 启动的不一定有，从 /etc/passwd 里查 */
const LOGIN_SHELL = sh`
hy_passwd() {
  hy_ph=; hy_ps=
  [ -r /etc/passwd ] || return 0
  hy_u=$(id -un 2>/dev/null)
  while IFS=: read -r hy_f _ _ _ _ hy_ph hy_ps; do
    [ "$hy_f" != "$hy_u" ] || return 0
  done </etc/passwd
  hy_ph=; hy_ps=
}
hy_lsh() {
  S=\${SHELL:-}
  if [ ! -x "$S" ]; then hy_passwd; S=$hy_ps; fi
  case $S in */nologin|*/false) S=;; esac
  [ -x "$S" ] || S=/bin/sh
}
`;

/**
 * 约定：
 * - 处理函数成功时先打印 OK 一行，再打印数据，返回 0；失败时用 hy_fail 记下代码，返回非 0。
 * - hy_req 在一切正常时补一个「.」作为结尾。读到一半出错（或远程的 base64 失败）时没有它，
 *   本机就知道内容不完整，不会把半个文件当成整个。
 * - hy_real 的结果放在 R 里，不用命令替换：命令替换要多开一个进程，还会吃掉结尾的换行。
 * - 删除、移动的对象本身是符号链接时，动的是链接而不是它指向的东西（hy_lchk 返回 0；返回 2 表示不是链接）。
 *   本机的实现删的是目标，但本机有回收站；远程删了就没了，而用户说「删掉这个链接」时并不想丢掉目标。
 */
const FUNCTIONS = sh`
hy_fail() { hy_ec=$1; hy_em=\${2:-}; return 1; }

hy_sys() {
  case $1 in
    *'No such file'*|*'nonexistent'*) hy_fail ENOENT "$1";;
    *'ermission denied'*|*'not permitted'*) hy_fail EACCES "$1";;
    *'Not a directory'*|*'not a directory'*) hy_fail ENOTDIR "$1";;
    *'s a directory'*) hy_fail EISDIR "$1";;
    *'ile exists'*) hy_fail EEXIST "$1";;
    *'No space left'*|*'uota exceeded'*) hy_fail ENOSPC "$1";;
    *'ead-only file system'*) hy_fail EROFS "$1";;
    *'subdirectory of itself'*) hy_fail EINVAL "$1";;
    *) hy_fail EIO "$1";;
  esac
}

hy_try() {
  hy_o=$("$@" 2>&1) && return 0
  hy_sys "$hy_o"
}

hy_req() {
  hy_id=$1; shift
  {
    hy_ec=
    if "$@"; then printf .; elif [ -n "$hy_ec" ]; then printf 'ERR %s %s.' "$hy_ec" "$hy_em"; fi
  } </dev/null 2>/dev/null | base64
  printf '\n%s %s\n' "$hy_m" "$hy_id"
}

hy_raw() {
  hy_id=$1; shift
  "$@" </dev/null 2>/dev/null
  printf '\n%s %s\n' "$hy_m" "$hy_id"
}

if command -v readlink >/dev/null 2>&1; then
  hy_link() { readlink "$1"; }
else
  hy_link() { hy_o=$(ls -ld "$1") && printf '%s\n' "\${hy_o#*"$1 -> "}"; }
fi

hy_real() {
  hy_todo=$1; R=; hy_n=0
  while [ -n "$hy_todo" ]; do
    case $hy_todo in
      */*) hy_c=\${hy_todo%%/*}; hy_todo=\${hy_todo#*/};;
      *) hy_c=$hy_todo; hy_todo=;;
    esac
    case $hy_c in
      ''|.) continue;;
      ..) R=\${R%/*}; continue;;
    esac
    if [ -L "$R/$hy_c" ]; then
      hy_n=$((hy_n + 1))
      [ "$hy_n" -le 40 ] || return 1
      hy_t=$(hy_link "$R/$hy_c" && printf x) || return 1
      hy_t=\${hy_t%x}; hy_t=\${hy_t%"$hy_nl"}
      case $hy_t in ''|*"$hy_nl"*) return 1;; /*) R=;; esac
      hy_todo=$hy_t/$hy_todo
    else
      R=$R/$hy_c
    fi
  done
  R=\${R:-/}
}

hy_hit() {
  [ "$hy_g" = "$1" ] && return 0
  [ "$hy_op" = in ] || return 1
  [ "$1" = / ] && return 0
  case $hy_g in "$1"/*) return 0;; esac
  return 1
}

hy_any() {
  hy_op=$1; hy_g=$2; shift 2
  if [ "$hy_op" = list ]; then
    for hy_r do hy_real "$hy_r" && printf '%s\0' "$R"; done
    return 0
  fi
  if [ -z "$hy_ci" ]; then
    for hy_r do hy_real "$hy_r" && hy_hit "$R" && return 0; done
    return 1
  fi
  hy_l=
  for hy_r do hy_real "$hy_r" && hy_l=$hy_l$R$hy_nl; done
  hy_l=$(printf '%s\n%s' "$hy_g" "$hy_l" | tr '[:upper:]' '[:lower:]' && printf x)
  hy_l=\${hy_l%x}
  hy_g=\${hy_l%%"$hy_nl"*}; hy_l=\${hy_l#*"$hy_nl"}
  while [ -n "$hy_l" ]; do
    hy_hit "\${hy_l%%"$hy_nl"*}" && return 0
    hy_l=\${hy_l#*"$hy_nl"}
  done
  return 1
}

hy_chk() {
  hy_real "$3" || { hy_fail ELOOP; return 1; }
  hy_x=$R
  if "hy_c_$1" s in "$hy_x"; then hy_fail EVIOLATION sensitive; return 1; fi
  "hy_c_$1" "$2" in "$hy_x" || { hy_fail EVIOLATION "$2"; return 1; }
  R=$hy_x
}

hy_lchk() {
  hy_b=\${2##*/}; hy_p=\${2%/*}
  hy_real "\${hy_p:-/}" || { hy_fail ELOOP; return 1; }
  hy_x=\${R%/}/$hy_b
  if [ -z "$hy_b" ] || [ ! -L "$hy_x" ]; then return 2; fi
  if "hy_c_$1" s in "$hy_x"; then hy_fail EVIOLATION sensitive; return 1; fi
  "hy_c_$1" w in "$hy_x" || { hy_fail EVIOLATION w; return 1; }
  R=$hy_x
}

hy_notroot() {
  hy_x=$R
  if "hy_c_$1" a same "$hy_x"; then hy_fail EROOT; return 1; fi
  R=$hy_x
}

hy_exists() {
  [ -e "$1" ] || [ -L "$1" ] || hy_try stat "$1"
}

hy_resolve() { hy_chk "$1" "$2" "$3" || return 1; printf 'OK\n%s' "$R"; }

hy_read() {
  hy_chk "$1" r "$2" || return 1
  if [ -d "$R" ]; then hy_fail EISDIR; return 1; fi
  if [ ! -f "$R" ]; then
    hy_exists "$R" || return 1
    hy_fail EINVAL 'not a regular file'; return 1
  fi
  if [ ! -r "$R" ]; then hy_fail EACCES; return 1; fi
  printf 'OK\n'
  cat "$R"
}

hy_stat1() {
  hy_chk "$1" r "$2" || return 1
  hy_o=$(hy_stat "$R" 2>&1) || { hy_sys "$hy_o"; return 1; }
  hy_y=file
  [ -d "$R" ] && hy_y=dir
  printf 'OK\n%s %s' "$hy_y" "$hy_o"
}

hy_stats() {
  hy_chk "$1" r "$2" || return 1
  cd "$R" || { hy_fail ENOENT; return 1; }
  shift 2
  printf 'OK\n'
  hy_stat "$@"
  return 0
}

hy_list() {
  hy_chk "$1" r "$2" || return 1
  if [ ! -d "$R" ]; then
    hy_exists "$R" || return 1
    hy_fail ENOTDIR; return 1
  fi
  if [ ! -r "$R" ] || [ ! -x "$R" ]; then hy_fail EACCES; return 1; fi
  cd "$R" || { hy_fail EACCES; return 1; }
  printf 'OK\n'
  for hy_f in * .[!.]* ..?*; do
    if [ -d "./$hy_f" ]; then printf 'd%s\0' "$hy_f"
    elif [ -e "./$hy_f" ] || [ -L "./$hy_f" ]; then printf 'f%s\0' "$hy_f"
    fi
  done
  return 0
}

hy_mkdir() { hy_chk "$1" w "$2" && hy_try mkdir -p "$R" && printf 'OK\n'; }

hy_remove() {
  hy_lchk "$1" "$2"
  case $? in
    0) hy_try rm -f "$R" && printf 'OK\n'; return;;
    1) return 1;;
  esac
  hy_chk "$1" w "$2" && hy_notroot "$1" && hy_exists "$R" && hy_try rm -rf "$R" && printf 'OK\n'
}

hy_rename() {
  hy_lchk "$1" "$2"
  case $? in
    0) ;;
    1) return 1;;
    *) hy_chk "$1" w "$2" && hy_notroot "$1" || return 1;;
  esac
  hy_src=$R
  hy_chk "$1" w "$3" && hy_notroot "$1" || return 1
  hy_dst=$R
  hy_exists "$hy_src" || return 1
  if [ "$hy_src" = "$hy_dst" ]; then printf 'OK\n'; return 0; fi
  case $hy_dst in "$hy_src"/*) hy_fail EINVAL 'cannot move a directory into itself'; return 1;; esac
  hy_d=\${hy_dst%/*}
  hy_try mkdir -p "\${hy_d:-/}" || return 1
  if [ -d "$hy_dst" ] && ! hy_samefile "$hy_src" "$hy_dst"; then
    if [ ! -d "$hy_src" ]; then hy_fail EISDIR; return 1; fi
    rmdir "$hy_dst" 2>/dev/null || { hy_fail ENOTEMPTY; return 1; }
  elif [ -d "$hy_src" ] && [ -e "$hy_dst" ] && [ ! -d "$hy_dst" ]; then
    hy_fail ENOTDIR; return 1
  fi
  hy_try mv -f "$hy_src" "$hy_dst" && printf 'OK\n'
}

hy_samefile() { [ -n "$hy_ci" ] && [ "$(hy_ino "$1")" = "$(hy_ino "$2")" ]; }

hy_glob() {
  hy_chk "$1" r "$2" || return 1
  printf 'OK\n%s\0' "$R"
  "hy_c_$1" s list ''
  printf '\0'
  hy_chk "$1" r "$2"
  [ -d "$R" ] || return 0
  cd "$R" || { hy_fail EACCES; return 1; }
  shift 2
  find . "$@" -type f -print0
  return 0
}

hy_w0() {
  hy_we=; hy_wm=; hy_tmp=; hy_ec=
  hy_w0_do "$@" </dev/null >/dev/null 2>&1 || { hy_we=\${hy_ec:-EIO}; hy_wm=$hy_em; }
}

hy_w0_do() {
  hy_chk "$1" w "$2" || return 1
  hy_wr=$R
  if [ -d "$R" ]; then hy_fail EISDIR; return 1; fi
  if [ -e "$R" ]; then
    if [ ! -f "$R" ]; then hy_fail EINVAL 'not a regular file'; return 1; fi
    if [ ! -w "$R" ]; then hy_fail EACCES; return 1; fi
  fi
  hy_d=\${R%/*}
  [ -d "$hy_d/" ] || hy_try mkdir -p "$hy_d" || return 1
  hy_tmp=$hy_d/$3
  hy_o=$( { : >"$hy_tmp"; } 2>&1 ) || { hy_tmp=; hy_sys "$hy_o"; return 1; }
  if [ -e "$hy_wr" ]; then
    hy_o=$(hy_own "$hy_wr") || return 0
    chown "\${hy_o#* }" "$hy_tmp"
    chmod "\${hy_o%% *}" "$hy_tmp"
  fi
  return 0
}

hy_w1() {
  [ -z "$hy_we" ] || return 0
  hy_o=$( { printf %s "$1" | base64 $hy_bd >>"$hy_tmp"; } 2>&1 ) || {
    hy_sys "$hy_o"
    hy_we=$hy_ec; hy_wm=$hy_em
  }
}

hy_w2() {
  if [ -n "$hy_we" ]; then
    hy_fail "$hy_we" "$hy_wm"
  elif ! hy_chk "$1" w "$2"; then
    :
  elif [ "$R" != "$hy_wr" ] || [ -d "$R" ]; then
    hy_fail EIO 'target changed while writing'
  elif hy_try mv -f "$hy_tmp" "$R"; then
    printf 'OK\n'
    return 0
  fi
  [ -z "$hy_tmp" ] || rm -f "$hy_tmp"
  return 1
}

hy_readmany() {
  hy_cx=$1; hy_sep=$2; hy_max=$3; hy_left=$4; hy_first=1; shift 4
  printf 'OK\n'
  for hy_f do
    hy_ec=
    if ! hy_chk "$hy_cx" r "$hy_f" || [ ! -f "$R" ] || [ ! -r "$R" ]; then printf '\n%s s\n' "$hy_sep"; continue; fi
    hy_o=$(hy_stat "$R" 2>/dev/null) || { printf '\n%s s\n' "$hy_sep"; continue; }
    hy_sz=\${hy_o%% *}
    case $hy_sz in ''|*[!0-9]*) printf '\n%s s\n' "$hy_sep"; continue;; esac
    if [ "$hy_sz" -gt "$hy_max" ]; then printf '\n%s s\n' "$hy_sep"; continue; fi
    if [ -z "$hy_first" ] && [ "$hy_sz" -gt "$hy_left" ]; then printf '\n%s m\n' "$hy_sep"; break; fi
    hy_first=; hy_left=$((hy_left - hy_sz))
    printf '\n%s f\n' "$hy_sep"
    cat "$R"
  done
  hy_ec=
  return 0
}

hy_cwd() {
  hy_chk "$1" r "$2" || return 1
  if [ ! -d "$R" ]; then hy_fail ENOENT; return 1; fi
  printf 'OK\n%s' "$R"
}

hy_kill() {
  hy_pgid $$
  hy_k=$1
  if [ "\${2:-0}" -gt 1 ] && [ "$2" != "$P" ]; then hy_k=-$2; fi
  kill -s TERM -- "$hy_k"
  (
    for hy_i in 1 2 3; do
      sleep 1
      kill -s 0 -- "$hy_k" || exit 0
    done
    kill -s KILL -- "$hy_k"
  ) </dev/null >/dev/null 2>&1 &
  printf 'OK\n'
}

hy_info() {
  hy_lsh
  printf 'os %s\n' "$(uname -s)"
  printf 'arch %s\n' "$(uname -m)"
  printf 'hostname %s\n' "$(uname -n)"
  printf 'user %s\n' "$(id -un)"
  hy_h=\${HOME:-}
  if [ -z "$hy_h" ]; then hy_passwd; hy_h=$hy_ph; fi
  printf 'home %s\n' "$hy_h"
  printf 'shell %s\n' "$S"
  printf 'git %s\n' "$(git --version)"
}
`;

/** 取进程组号，放进 P。Linux 读 /proc，不用开进程；macOS 没有 /proc，用 ps */
const PGID = sh`
hy_pgid() {
  P=
  if [ -r "/proc/$1/stat" ]; then
    read -r P <"/proc/$1/stat"
    P=\${P##*) }; P=\${P#* }; P=\${P#* }; P=\${P%% *}
  else
    P=$(ps -o pgid= -p "$1" 2>/dev/null)
    P=\${P##* }
  fi
  case $P in ''|*[!0-9]*) P=0;; esac
}
`;

export interface SessionScriptOptions {
  marker: string;
  /** 远程的文件名是否不分大小写；不给时 macOS 算，其他不算 */
  caseInsensitive?: boolean;
}

/** 会话启动时送进去的全部定义，最后打印就绪标记（后面跟着缺少的命令） */
export function sessionScript(o: SessionScriptOptions): string {
  const ci = o.caseInsensitive === undefined ? `case $(uname -s) in Darwin) hy_ci=1;; esac` : o.caseInsensitive ? 'hy_ci=1' : ':';
  return [
    // 报错文字要按固定的英文识别；文件名按字节处理，不受远程语言设置影响
    'LC_ALL=C; export LC_ALL',
    'unset CDPATH',
    // 不占住启动时所在的目录
    'cd /',
    `hy_m=${shellQuote(o.marker)}`,
    "hy_nl='\n'",
    'hy_ci=; hy_tmp=; hy_we=; hy_wm=; hy_ec=; hy_em=',
    // 写到一半断线时标准输入结束，sh 随之退出，这里把临时文件带走
    `trap '[ -z "$hy_tmp" ] || rm -f "$hy_tmp"' EXIT`,
    `trap 'exit 1' HUP INT TERM`,
    LOGIN_SHELL,
    PGID,
    FUNCTIONS,
    ci,
    sh`
hy_miss=
for hy_f in ${REQUIRED_COMMANDS.join(' ')}; do
  command -v "$hy_f" >/dev/null 2>&1 || hy_miss="$hy_miss $hy_f"
done
if stat -c %s / >/dev/null 2>&1; then
  hy_sf=%Y
  case $(stat -c %.Y / 2>/dev/null) in ''|.*|*.|*[!0-9.]*) ;; *.*) hy_sf=%.Y;; esac
  hy_stat() { stat -L -c "%s $hy_sf %n" "$@"; }
  hy_own() { stat -L -c '%a %u:%g' "$1"; }
  hy_ino() { stat -L -c '%d:%i' "$1"; }
else
  hy_sf=%m
  case $(stat -f %Fm / 2>/dev/null) in ''|.*|*.|*[!0-9.]*) ;; *.*) hy_sf=%Fm;; esac
  hy_stat() { stat -L -f "%z $hy_sf %N" "$@"; }
  hy_own() { stat -L -f '%Lp %u:%g' "$1"; }
  hy_ino() { stat -L -f '%d:%i' "$1"; }
fi
hy_bd=-d
[ "$(printf 'QQ==' | base64 -d 2>/dev/null)" = A ] || hy_bd=-D
find / -prune -print0 >/dev/null 2>&1 || case $hy_miss in *' find'*) ;; *) hy_miss="$hy_miss find";; esac
printf '\n%s ready%s\n' "$hy_m" "$hy_miss"
`,
  ].join('\n');
}

/** 一组根目录和敏感目录，在会话里注册成一个函数，之后的请求只带它的名字，不用每次都把整份清单发一遍 */
export interface RemoteContext {
  id: string;
  script: string;
}

export interface RemoteContextRules {
  sensitive: string[];
  /** null 表示读取不限制 */
  read: string[] | null;
  write: string[];
  /** 不允许删除或移动的目录 */
  roots: string[];
}

export function remoteContext(rules: RemoteContextRules): RemoteContext {
  const args = (paths: string[]) => paths.map((p) => ` ${quoteLineArg(p)}`).join('');
  const body = [
    `hy_q=$1; shift`,
    `case $hy_q in`,
    `s) hy_any "$@"${args(rules.sensitive)};;`,
    rules.read === null ? `r) return 0;;` : `r) hy_any "$@"${args(rules.read)};;`,
    `w) hy_any "$@"${args(rules.write)};;`,
    `a) hy_any "$@"${args(rules.roots)};;`,
    `*) return 1;;`,
    `esac`,
  ].join('\n');
  const id = createHash('sha256').update(body).digest('hex').slice(0, 16);
  return { id, script: `hy_c_${id}() {\n${body}\n}` };
}

export interface ExecScriptOptions {
  marker: string;
  /** 已经检查过的真实路径 */
  cwd: string;
  env: Record<string, string>;
  command: string;
  loginShell: boolean;
}

/** 变量名不合规的没法 export；Windows 上才有这样的名字（例如 ProgramFiles(x86)），在远程也没有意义 */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 执行一条命令的脚本。全部放进一个函数里再调用：sh 要读到函数结尾才会执行，
 * 传到一半断线时不会执行半截脚本。
 */
export function execScript(o: ExecScriptOptions): string {
  if (LINE_BREAKS.test(o.cwd)) throw new Error('命令工作目录不能包含换行');
  const exports = Object.entries(o.env)
    .filter(([k]) => ENV_NAME.test(k))
    .map(([k, v]) => `export ${k}=${shellQuote(v)}`);
  const cwd = shellQuote(o.cwd);
  // 登录 shell 的启动文件里可能有 cd，所以执行命令之前再进一次工作目录
  const run = o.loginShell
    ? [
        'hy_lsh',
        `hy_cmd=${shellQuote(`cd ${cwd}; ${o.command}`)}`,
        // csh 不支持 -l 和 -c 连用；它不论是不是登录 shell 都会读 .cshrc，PATH 一般就设在那里
        'case $S in */csh|*/tcsh) exec "$S" -c "$hy_cmd" </dev/null;; esac',
        'exec "$S" -l -c "$hy_cmd" </dev/null',
      ]
    : [`exec sh -c ${shellQuote(o.command)} </dev/null`];
  return [
    LOGIN_SHELL,
    PGID,
    'hy_main() {',
    `cd ${cwd} || exit 126`,
    'hy_pgid $$',
    `printf '\\n%s\\n' ${shellQuote(o.marker)}`,
    `printf '\\n%s %s %s\\n' ${shellQuote(o.marker)} "$$" "$P" >&2`,
    ...exports,
    ...run,
    '}',
    'hy_main',
    '',
  ].join('\n');
}
