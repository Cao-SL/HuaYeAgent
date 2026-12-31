export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 相对来源窗口错开，免得新窗口正好盖住它 */
const OFFSET = 40;

/** 副窗口的位置：从来源窗口左上角错开一点，放不下时收回到屏幕工作区内 */
export function childBounds(parent: Rect, workArea: Rect, size: { width: number; height: number }): Rect {
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  const place = (from: number, start: number, room: number): number => Math.round(Math.min(Math.max(from + OFFSET, start), start + room));
  return {
    x: place(parent.x, workArea.x, workArea.width - width),
    y: place(parent.y, workArea.y, workArea.height - height),
    width,
    height,
  };
}
