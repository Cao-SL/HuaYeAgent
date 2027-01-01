import { parseProjectLocation, type ProjectRecord } from '@huaye/shared';

/** 远程项目在哪里。label 说明是哪台主机（「SSH · devbox」），text 再带上路径（「devbox:/srv/app」） */
export interface RemotePlace {
  kind: 'ssh' | 'wsl';
  label: string;
  text: string;
  /** 远程的绝对路径 */
  root: string;
}

export type ProjectPlace = { kind: 'local'; text: string } | RemotePlace;

type WithPath = Pick<ProjectRecord, 'path'>;

/**
 * 给用户看的项目位置。远程项目的 path 是内部用的位置串（ssh://…，路径做过百分号转义），不能直接显示，
 * 所以界面上凡是要显示项目路径的地方都经过这里。
 */
export function projectPlace(project: WithPath): ProjectPlace {
  const loc = parseProjectLocation(project.path);
  if (loc.kind === 'local') return { kind: 'local', text: loc.root };
  const target = loc.kind === 'wsl' ? loc.distro : loc.port === undefined ? loc.host : `${loc.host}:${loc.port}`;
  return { kind: loc.kind, label: `${loc.kind === 'wsl' ? 'WSL' : 'SSH'} · ${target}`, text: `${target}:${loc.root}`, root: loc.root };
}

/** 是远程项目时返回它的位置，否则 undefined */
export function remotePlace(project: WithPath | undefined): RemotePlace | undefined {
  const place = project && projectPlace(project);
  return place && place.kind !== 'local' ? place : undefined;
}

export const isRemoteProject = (project: WithPath | undefined): boolean => remotePlace(project) !== undefined;

/**
 * 工具调用里的文件路径 → 文件面板能打开的路径；打不开时为 undefined。
 *
 * 本机项目原样返回，主进程认得绝对路径。远程项目的文件接口只收项目相对路径，而模型常给绝对路径，
 * 所以在这里换算；项目之外的（/etc/hosts、~/…）面板打不开。
 */
export function panelFilePath(project: WithPath | undefined, path: string): string | undefined {
  const root = remotePlace(project)?.root;
  if (root === undefined) return path;
  if (/^~(?:\/|$)/.test(path)) return undefined;
  const base = posixSegments(root);
  const target = posixSegments(path.startsWith('/') ? path : `${root}/${path}`);
  return target.length > base.length && base.every((seg, i) => seg === target[i]) ? target.slice(base.length).join('/') : undefined;
}

/** 绝对路径拆成各段，`.` 和 `..` 已经算掉 */
function posixSegments(path: string): string[] {
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (seg === '..') out.pop();
    else if (seg && seg !== '.') out.push(seg);
  }
  return out;
}
