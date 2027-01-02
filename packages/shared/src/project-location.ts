/**
 * 项目文件夹的位置。远程项目和本机项目共用 ProjectRecord.path 这一列（见 ADR 0004）：
 * 远程的写成带协议头的 URI，没改到的老代码把它当本机路径用会直接失败，而不是碰到本机上恰好同名的目录。
 *
 * 渲染进程也会用到，所以不依赖 node 的任何模块。
 */
export type ProjectLocation =
  | { kind: 'local'; root: string }
  /** root 是远程的绝对 POSIX 路径 */
  | { kind: 'wsl'; distro: string; root: string }
  /** host 可以是 user@host，也可以是 ~/.ssh/config 里的别名 */
  | { kind: 'ssh'; host: string; port?: number; root: string };

/**
 * 名字会成为 wsl.exe / ssh 的启动参数，不能以 - 开头，否则会被当成选项（例如 -oProxyCommand=…）。
 */
export function isValidWslDistro(name: string): boolean {
  return /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(name);
}

/**
 * 不支持直接写 IPv6 地址：冒号和端口的写法有歧义，需要时可以在 ~/.ssh/config 里起一个别名。
 * @ 两边都不能以 - 开头：ssh 会把主机名代入用户配置的 ProxyCommand。
 */
export function isValidSshHost(host: string): boolean {
  return /^(?:[A-Za-z0-9._][A-Za-z0-9._-]*@)?[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(host);
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/** 远程的路径要放进一行请求里，换行和 NUL 表达不了 */
const UNSUPPORTED_CHARS = /[\0\r\n]/;

/** 同一个目录只能有一种写法，否则数据库里 path 的唯一约束拦不住重复添加 */
function normalizeRemoteRoot(root: string): string {
  const out: string[] = [];
  for (const part of root.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}

function parseRemoteRoot(encoded: string): string | null {
  try {
    const root = decodeURIComponent(encoded);
    return UNSUPPORTED_CHARS.test(root) ? null : normalizeRemoteRoot(root);
  } catch {
    // 不合规的百分号转义
    return null;
  }
}

/** 认不出来的一律当本机路径 */
export function parseProjectLocation(path: string): ProjectLocation {
  const local: ProjectLocation = { kind: 'local', root: path };
  const m = /^(wsl|ssh):\/\/([^/]+)(\/.*)$/s.exec(path);
  if (!m) return local;
  const authority = m[2]!;
  const root = parseRemoteRoot(m[3]!);
  if (root === null) return local;

  if (m[1] === 'wsl') return isValidWslDistro(authority) ? { kind: 'wsl', distro: authority, root } : local;

  const withPort = /^(.*):(\d{1,5})$/.exec(authority);
  const host = withPort ? withPort[1]! : authority;
  if (!isValidSshHost(host)) return local;
  if (!withPort) return { kind: 'ssh', host, root };
  const port = Number(withPort[2]);
  return isValidPort(port) ? { kind: 'ssh', host, port, root } : local;
}

/** 名字、端口或路径不合规时抛错：写进去也读不回来，不如当场报出来 */
export function formatProjectLocation(loc: ProjectLocation): string {
  if (loc.kind === 'local') return loc.root;
  if (!loc.root.startsWith('/')) throw new Error(`远程项目的路径必须是绝对路径：${loc.root}`);
  if (UNSUPPORTED_CHARS.test(loc.root)) throw new Error('远程项目的路径不能包含换行');
  const encoded = normalizeRemoteRoot(loc.root).split('/').map(encodeURIComponent).join('/');
  if (loc.kind === 'wsl') {
    if (!isValidWslDistro(loc.distro)) throw new Error(`WSL 发行版名称不合规：${loc.distro}`);
    return `wsl://${loc.distro}${encoded}`;
  }
  if (!isValidSshHost(loc.host)) throw new Error(`SSH 主机名不合规：${loc.host}`);
  if (loc.port !== undefined && !isValidPort(loc.port)) throw new Error(`SSH 端口不合规：${loc.port}`);
  return `ssh://${loc.host}${loc.port === undefined ? '' : `:${loc.port}`}${encoded}`;
}

export function isRemoteProjectPath(path: string): boolean {
  return parseProjectLocation(path).kind !== 'local';
}
