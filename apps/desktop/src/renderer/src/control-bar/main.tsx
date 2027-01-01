import { createRoot } from 'react-dom/client';
import '../styles.css';
import type { ControlBarBridge } from '../../../shared/control-bar';
import { ControlBar } from './ControlBar';

declare global {
  interface Window {
    controlBar: ControlBarBridge;
  }
}

// 窗口本身是透明的，只有中间那条有底色
document.documentElement.classList.add('has-material');

const root = createRoot(document.getElementById('root')!);
window.controlBar.onState((state) => {
  document.documentElement.lang = state.lang;
  root.render(<ControlBar state={state} onStop={() => window.controlBar.stop()} />);
});
