import { defaultUrlTransform, type UrlTransform } from 'react-markdown';

const LOCAL_HREF = /^(?:file:|[a-z]:(?:[\\/]|%5c))/i;

/**
 * 默认规则把 `C:\…`、`file://` 当成未知协议清空，模型列出的本地文件就成了点不动的空链接。
 * 只对链接放行（交给宿主决定怎么打开）；图片地址仍走默认规则，避免渲染进程直接加载本地文件。
 */
export const markdownUrlTransform: UrlTransform = (url, key) =>
  key === 'href' && LOCAL_HREF.test(url) ? url : defaultUrlTransform(url);
