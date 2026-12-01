/**
 * 内置硬性黑名单：任何模式、任何用户规则都无法放行。
 * 目标是拦截「不可挽回」的操作，同时避免误杀日常命令（如 `rm -rf ./dist`）。
 */
import { lt, type LocalizedText } from '@huaye/shared';
import { commandName, DOWNLOADERS, INTERPRETERS, nestedScript, stripWrappers } from './command-analysis';
import { expandCommandPath, isFsRoot, isWithin, samePath, type PathEnv } from './path-utils';
import { parseShell, type ParsedShell, type ShellSegment } from './shell-parse';

export interface BlacklistEnv {
  pathEnv: PathEnv;
  /** 命令执行目录（一般为项目根），null 时以家目录为准 */
  cwd: string | null;
  /** 允许写入的根目录：位于其中的路径不受「系统目录」规则限制 */
  writableRoots: string[];
  extraSensitivePaths?: string[];
}

type SensitiveKind =
  | 'ssh'
  | 'aws'
  | 'gpg'
  | 'azure'
  | 'kube'
  | 'docker'
  | 'gcloud'
  | 'netrc'
  | 'gitCredentials'
  | 'pgpass'
  | 'passwordStore'
  | 'keyring'
  | 'browser'
  | 'browserCookies'
  | 'windowsCredentials'
  | 'windowsDpapi'
  | 'shadow'
  | 'sudoers'
  | 'custom';

interface LabeledPath {
  path: string;
  label: LocalizedText;
}

const S = (k: SensitiveKind): LocalizedText => lt(`decision.sensitive.${k}`);

/** 密钥 / 凭据 / 浏览器配置等敏感位置（读写都禁止）。 */
export function sensitivePaths(env: PathEnv, extra: string[] = []): LabeledPath[] {
  const h = (...p: string[]) => env.api.join(env.homeDir, ...p);
  const list: LabeledPath[] = [
    { path: h('.ssh'), label: S('ssh') },
    { path: h('.aws'), label: S('aws') },
    { path: h('.gnupg'), label: S('gpg') },
    { path: h('.azure'), label: S('azure') },
    { path: h('.kube'), label: S('kube') },
    { path: h('.docker', 'config.json'), label: S('docker') },
    { path: h('.config', 'gcloud'), label: S('gcloud') },
    { path: h('.netrc'), label: S('netrc') },
    { path: h('.git-credentials'), label: S('gitCredentials') },
    { path: h('.pgpass'), label: S('pgpass') },
    { path: h('.password-store'), label: S('passwordStore') },
    { path: h('.local', 'share', 'keyrings'), label: S('keyring') },
    // 浏览器配置（Cookie、保存的密码）
    { path: h('.mozilla'), label: S('browser') },
    { path: h('.config', 'google-chrome'), label: S('browser') },
    { path: h('.config', 'chromium'), label: S('browser') },
    { path: h('.config', 'BraveSoftware'), label: S('browser') },
    { path: h('.config', 'microsoft-edge'), label: S('browser') },
    { path: h('Library', 'Keychains'), label: S('keyring') },
    { path: h('Library', 'Cookies'), label: S('browserCookies') },
    { path: h('Library', 'Safari'), label: S('browser') },
    { path: h('Library', 'Application Support', 'Google', 'Chrome'), label: S('browser') },
    { path: h('Library', 'Application Support', 'Firefox'), label: S('browser') },
    { path: h('Library', 'Application Support', 'Microsoft Edge'), label: S('browser') },
    { path: h('Library', 'Application Support', 'BraveSoftware'), label: S('browser') },
  ];
  if (env.platform === 'win32') {
    const local = h('AppData', 'Local');
    const roaming = h('AppData', 'Roaming');
    list.push(
      { path: env.api.join(local, 'Google', 'Chrome', 'User Data'), label: S('browser') },
      { path: env.api.join(local, 'Microsoft', 'Edge', 'User Data'), label: S('browser') },
      { path: env.api.join(local, 'BraveSoftware'), label: S('browser') },
      { path: env.api.join(roaming, 'Mozilla', 'Firefox'), label: S('browser') },
      { path: env.api.join(roaming, 'Opera Software'), label: S('browser') },
      { path: env.api.join(local, 'Microsoft', 'Credentials'), label: S('windowsCredentials') },
      { path: env.api.join(roaming, 'Microsoft', 'Credentials'), label: S('windowsCredentials') },
      { path: env.api.join(roaming, 'Microsoft', 'Protect'), label: S('windowsDpapi') },
    );
  } else {
    list.push({ path: '/etc/shadow', label: S('shadow') }, { path: '/etc/sudoers', label: S('sudoers') });
  }
  for (const p of extra) list.push({ path: p, label: S('custom') });
  return list;
}

/** 系统关键目录（禁止写入，读取允许）。 */
export function systemPaths(env: PathEnv): string[] {
  if (env.platform === 'win32') {
    return ['C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData\\Microsoft'];
  }
  return ['/etc', '/bin', '/sbin', '/usr', '/boot', '/dev', '/proc', '/sys', '/lib', '/lib64', '/System', '/Library', '/private/etc', '/var/db'];
}

const DEV_SAFE = /^\/dev\/(null|zero|stdout|stderr|stdin|tty|random|urandom|fd\/\d+)$/;

export function findSensitive(env: PathEnv, absPath: string, extra?: string[]): LabeledPath | null {
  for (const s of sensitivePaths(env, extra)) {
    if (isWithin(env, absPath, s.path)) return s;
  }
  return null;
}

export function isSystemPath(env: PathEnv, absPath: string): boolean {
  if (DEV_SAFE.test(absPath.replace(/\\/g, '/'))) return false;
  return systemPaths(env).some((s) => isWithin(env, absPath, s));
}

/** 对单个路径的黑名单检查，返回原因引用（中文文本用 actionText 渲染）或 null。 */
export function checkPathBlacklist(absPath: string, access: 'read' | 'write', env: BlacklistEnv): LocalizedText | null {
  const s = findSensitive(env.pathEnv, absPath, env.extraSensitivePaths);
  if (s) {
    return lt(access === 'read' ? 'decision.blacklist.readSensitive' : 'decision.blacklist.writeSensitive', { label: s.label, path: absPath });
  }
  if (access === 'write' && isSystemPath(env.pathEnv, absPath) && !env.writableRoots.some((r) => isWithin(env.pathEnv, absPath, r))) {
    return lt('decision.blacklist.systemDir', { path: absPath });
  }
  return null;
}

// ---------------------------------------------------------------- 命令

/** 去掉末尾通配，`/*`、`C:\*.*` 视同对根目录操作 */
function stripTrailingGlob(t: string): string {
  let s = t;
  for (;;) {
    const next = s.replace(/[\\/]?\*(\.\*)?$/, '').replace(/[\\/]\.\*$/, '');
    if (next === s) break;
    s = next;
  }
  return s === '' && t.startsWith('/') ? '/' : s;
}

/** 递归删除 / 递归改权限时视为灾难性的目标：根、盘符根、家目录、家目录的父目录（/home、C:\Users）。 */
function isCatastrophicTarget(token: string, env: BlacklistEnv): boolean {
  const pe = env.pathEnv;
  const raw = stripTrailingGlob(token);
  if (raw === '' && token.includes('*')) {
    // 单独的 `*`：在家目录或根目录下执行才是灾难
    const cwd = env.cwd ?? pe.homeDir;
    return samePath(pe, cwd, pe.homeDir) || isFsRoot(pe, cwd);
  }
  if (raw === '') return false;
  if (raw === '/' || raw === '~' || raw === '~/') return true;
  const abs = expandCommandPath(pe, raw, env.cwd);
  if (isFsRoot(pe, abs)) return true;
  if (samePath(pe, abs, pe.homeDir)) return true;
  if (samePath(pe, abs, pe.api.dirname(pe.homeDir))) return true;
  return isSystemPath(pe, abs) && systemPaths(pe).some((s) => samePath(pe, abs, s));
}

function nonFlagArgs(args: string[], flagPattern: RegExp = /^-/): string[] {
  const out: string[] = [];
  let endOfFlags = false;
  for (const a of args) {
    if (!endOfFlags && a === '--') {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && flagPattern.test(a) && a !== '-') continue;
    out.push(a);
  }
  return out;
}

const CMD_FLAG = /^\/[a-zA-Z](:\S*)?$/;

function checkRecursiveDelete(name: string, args: string[], env: BlacklistEnv): LocalizedText | null {
  const reason = lt('decision.blacklist.recursiveDelete');
  if (name === 'rm') {
    if (args.includes('--no-preserve-root')) return reason;
    const recursive = args.some((a) => a === '--recursive' || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(a));
    if (recursive && nonFlagArgs(args).some((t) => isCatastrophicTarget(t, env))) return reason;
    return null;
  }
  if (name === 'remove-item' || name === 'ri' || name === 'rmdir' || name === 'rd' || name === 'del' || name === 'erase') {
    const psRecursive = args.some((a) => /^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i.test(a));
    const cmdRecursive = args.some((a) => /^\/s$/i.test(a));
    if (!psRecursive && !cmdRecursive) return null;
    const targets = args.filter((a) => !/^-/.test(a) && !CMD_FLAG.test(a));
    if (targets.some((t) => isCatastrophicTarget(t, env))) return reason;
  }
  return null;
}

function checkFindDelete(args: string[], env: BlacklistEnv): LocalizedText | null {
  const deletes = args.includes('-delete') || args.some((a, i) => (a === '-exec' || a === '-execdir') && commandName(args[i + 1]) === 'rm');
  if (!deletes) return null;
  const roots: string[] = [];
  for (const a of args) {
    if (a.startsWith('-') || a === '(' || a === '!') break;
    roots.push(a);
  }
  return roots.some((r) => isCatastrophicTarget(r, env)) ? lt('decision.blacklist.bulkDelete') : null;
}

function checkRecursivePerm(name: string, args: string[], env: BlacklistEnv): LocalizedText | null {
  if (!['chmod', 'chown', 'chgrp'].includes(name)) return null;
  if (!args.some((a) => a === '--recursive' || /^-[a-zA-Z]*R[a-zA-Z]*$/.test(a))) return null;
  return nonFlagArgs(args).slice(1).some((t) => isCatastrophicTarget(t, env)) ? lt('decision.blacklist.recursivePerm') : null;
}

const DISK_DEVICE = /^(\/dev\/(sd|hd|vd|xvd|nvme|mmcblk|disk|rdisk|md|dm-|mapper|loop)|\\\\\.\\(physicaldrive|[a-z]:))/i;

function checkDisk(name: string, args: string[]): LocalizedText | null {
  const reason = lt('decision.blacklist.disk');
  if (name === 'format' || name === 'diskpart' || name === 'format-volume' || name === 'clear-disk' || name === 'initialize-disk') return reason;
  if (name === 'mkfs' || name.startsWith('mkfs.') || name === 'mke2fs' || name === 'mkswap' || name === 'wipefs' || name.startsWith('newfs')) return reason;
  if (name === 'sfdisk' || name === 'parted' || name === 'sgdisk') return reason;
  if (name === 'shred' && args.some((a) => DISK_DEVICE.test(a))) return reason;
  if (name === 'fdisk' && !args.includes('-l')) return reason;
  if (name === 'diskutil' && args.some((a) => /^(erase|zero|secureErase|reformat|partitionDisk|eraseDisk|eraseVolume|zeroDisk|randomDisk)/i.test(a))) return reason;
  if (name === 'cipher' && args.some((a) => /^\/w/i.test(a))) return reason;
  if (name === 'dd') {
    const of = args.find((a) => a.startsWith('of='));
    if (of) {
      const target = of.slice(3);
      if (DISK_DEVICE.test(target) || (target.startsWith('/dev/') && !DEV_SAFE.test(target))) return reason;
    }
  }
  return null;
}

function checkPower(name: string, args: string[]): LocalizedText | null {
  const reason = lt('decision.blacklist.power');
  if (['shutdown', 'reboot', 'halt', 'poweroff', 'stop-computer', 'restart-computer'].includes(name)) return reason;
  if ((name === 'init' || name === 'telinit') && ['0', '6'].includes(args[0] ?? '')) return reason;
  if ((name === 'systemctl' || name === 'loginctl') && ['poweroff', 'reboot', 'halt', 'kexec'].includes(args[0] ?? '')) return reason;
  return null;
}

/** 写入型命令：哪些参数是被修改的路径 */
function writeTargets(name: string, args: string[]): string[] {
  const all = () => nonFlagArgs(args).filter((a) => !CMD_FLAG.test(a));
  const last = () => {
    const xs = all();
    return xs.length > 0 ? [xs[xs.length - 1]!] : [];
  };
  switch (name) {
    case 'rm':
    case 'rmdir':
    case 'touch':
    case 'mkdir':
    case 'tee':
    case 'truncate':
    case 'shred':
    case 'unlink':
    case 'mv':
    case 'move':
    case 'mi':
    case 'move-item':
    case 'set-content':
    case 'sc':
    case 'add-content':
    case 'ac':
    case 'out-file':
    case 'new-item':
    case 'ni':
    case 'remove-item':
    case 'ri':
    case 'del':
    case 'erase':
    case 'rd':
    case 'rename-item':
    case 'ren':
    case 'rename':
    case 'attrib':
    case 'icacls':
    case 'takeown':
    case 'clear-content':
      return all();
    case 'chmod':
    case 'chown':
    case 'chgrp':
      return all().slice(1);
    case 'cp':
    case 'copy':
    case 'copy-item':
    case 'cpi':
    case 'install':
    case 'ln':
    case 'xcopy':
    case 'robocopy':
    case 'rsync':
      return last();
    case 'sed':
    case 'perl':
      return args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place')) ? all().slice(1) : [];
    case 'dd': {
      const of = args.find((a) => a.startsWith('of='));
      return of ? [of.slice(3)] : [];
    }
    default:
      return [];
  }
}

const SENSITIVE_TEXT =
  /(^|[\s'"=:(])(~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)[\\/](\.ssh|\.aws|\.gnupg|\.azure|\.kube|\.netrc|\.git-credentials|\.password-store|\.config[\\/]gcloud)(?=$|[\\/\s'")])/i;

const FORK_BOMBS = [
  /:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:\s*&/,
  /\b([A-Za-z_][\w.-]*)\s*\(\s*\)\s*\{[^}]*\b\1\s*\|\s*\1\s*&/,
  /%0\s*\|\s*%0/,
];

const PS_REMOTE_EXEC = [
  /\b(iex|invoke-expression)\b[\s\S]*\b(iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|downloadfile|net\.webclient|curl|wget)\b/i,
];

function looksLikePathArg(t: string): string {
  // --file=~/.ssh/id_rsa、of=/dev/sda
  const eq = t.indexOf('=');
  return eq > 0 && /^-{0,2}[\w-]+=/.test(t) ? t.slice(eq + 1) : t;
}

function checkSegment(seg: ShellSegment, env: BlacklistEnv, pipelineDownload: boolean, depth: number): LocalizedText | null {
  const stripped = stripWrappers(seg.argv);
  const argv = stripped.argv;
  const name = commandName(argv[0]);
  const args = argv.slice(1);

  const r =
    checkRecursiveDelete(name, args, env) ??
    (name === 'find' ? checkFindDelete(args, env) : null) ??
    checkRecursivePerm(name, args, env) ??
    checkDisk(name, args) ??
    checkPower(name, args);
  if (r) return r;

  if (INTERPRETERS.has(name)) {
    if (pipelineDownload) return lt('decision.blacklist.remoteScriptPipe');
    if (seg.substitutions.some((s) => parseShell(s).segments.some((x) => DOWNLOADERS.has(commandName(stripWrappers(x.argv).argv[0]))))) {
      return lt('decision.blacklist.remoteScript');
    }
  }

  // 系统目录写入
  for (const t of writeTargets(name, args)) {
    if (t.includes('$') && !/^(\$HOME|\$\{HOME\}|\$env:USERPROFILE)/i.test(t)) continue;
    const abs = expandCommandPath(env.pathEnv, t, env.cwd);
    if (isSystemPath(env.pathEnv, abs) && !env.writableRoots.some((w) => isWithin(env.pathEnv, abs, w))) {
      return lt('decision.blacklist.systemDir', { path: t });
    }
  }

  // 敏感目录：任何参数指向它都拒绝（读写皆禁）
  for (const t of args) {
    if (t.startsWith('-') && !t.includes('=')) continue;
    const s = findSensitive(env.pathEnv, expandCommandPath(env.pathEnv, looksLikePathArg(t), env.cwd), env.extraSensitivePaths);
    if (s) return lt('decision.blacklist.accessSensitive', { label: s.label });
  }

  for (const rd of seg.redirects) {
    if (rd.dynamic && !/^(\$HOME|\$\{HOME\})/.test(rd.target)) continue;
    const abs = expandCommandPath(env.pathEnv, rd.target, env.cwd);
    const access = rd.op.startsWith('<') && rd.op !== '<>' ? 'read' : 'write';
    if (access === 'write' && DISK_DEVICE.test(rd.target)) return lt('decision.blacklist.disk');
    const p = checkPathBlacklist(abs, access, env);
    if (p) return p;
  }

  if (depth < 4) {
    const inner = nestedScript(argv);
    if (inner) {
      const nested = checkCommandBlacklist(inner, env, depth + 1);
      if (nested) return nested;
    }
    for (const sub of seg.substitutions) {
      const nested = checkCommandBlacklist(sub, env, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

/** 对整条命令做黑名单检查，返回原因引用或 null。 */
export function checkCommandBlacklist(command: string, env: BlacklistEnv, depth = 0, parsed?: ParsedShell): LocalizedText | null {
  if (FORK_BOMBS.some((re) => re.test(command))) return lt('decision.blacklist.forkBomb');
  if (PS_REMOTE_EXEC.some((re) => re.test(command))) return lt('decision.blacklist.remoteScript');
  if (SENSITIVE_TEXT.test(command)) return lt('decision.blacklist.secretsText');

  const p = parsed ?? parseShell(command);
  let pipelineDownload = false;
  for (const seg of p.segments) {
    const isPiped = seg.prevOp === '|' || seg.prevOp === '|&';
    if (!isPiped) pipelineDownload = false;
    const r = checkSegment(seg, env, isPiped && pipelineDownload, depth);
    if (r) return r;
    if (DOWNLOADERS.has(commandName(stripWrappers(seg.argv).argv[0]))) pipelineDownload = true;
  }
  return null;
}
