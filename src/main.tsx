import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';

async function bootstrap() {
  // 动态游戏数据必须在 seed.ts / App 首次 import 前确定，这样所有页面的静态导出仍可直接使用。
  const { loadRuntimeGameData } = await import('./data/runtimeGameData');
  await loadRuntimeGameData();
  const { default: App } = await import('./App');
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void bootstrap();
