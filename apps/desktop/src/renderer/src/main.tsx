import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { isMac, isWin } from './lib/api';

document.documentElement.classList.add(isMac ? 'platform-mac' : isWin ? 'platform-win' : 'platform-linux');
if (window.huayeBridge.material) document.documentElement.classList.add('has-material');
if (window.huayeBridge.noBlur) document.documentElement.classList.add('no-backdrop-blur');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
