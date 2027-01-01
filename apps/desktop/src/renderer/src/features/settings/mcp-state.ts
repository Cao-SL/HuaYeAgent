import type { BadgeTone } from '@huaye/ui';
import type { McpStatus } from '../../../../shared/api';
import type { MessageKey } from '../../i18n';

/** MCP 服务的连接状态怎么显示。MCP 设置页和插件页共用 */
export const MCP_STATE: Record<McpStatus['state'], { label: MessageKey; tone: BadgeTone }> = {
  connected: { label: 'mcp.state.connected', tone: 'success' },
  connecting: { label: 'mcp.state.connecting', tone: 'accent' },
  disconnected: { label: 'mcp.state.disconnected', tone: 'neutral' },
  error: { label: 'mcp.state.error', tone: 'danger' },
};
