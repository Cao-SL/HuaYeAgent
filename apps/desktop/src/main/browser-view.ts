import { session, WebContentsView, type Session } from 'electron';

/** 与应用自身的会话分开；persist: 前缀让登录状态重启后仍在 */
const PARTITION = 'persist:huaye-browser';

let prepared: Session | null = null;

function browserSession(onDownloadBlocked: (webContentsId: number, fileName: string) => void): Session {
  if (prepared) return prepared;
  const ses = session.fromPartition(PARTITION);
  // 网页要摄像头、定位、通知等一律拒绝：面板只用来看页面
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on('will-download', (e, item, wc) => {
    e.preventDefault();
    onDownloadBlocked(wc.id, item.getFilename());
  });
  prepared = ses;
  return ses;
}

export function createBrowserView(onDownloadBlocked: (webContentsId: number, fileName: string) => void): WebContentsView {
  return new WebContentsView({
    webPreferences: {
      session: browserSession(onDownloadBlocked),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });
}
