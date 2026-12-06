import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles/app.css';
import './styles/lessons.css';
import { App } from './App.tsx';
import { patchStore } from './store/index.ts';

// Test/dev hook for Playwright and debugging. Not used by the app itself.
if (import.meta.env.DEV) {
  (window as unknown as { __fxstudio: unknown }).__fxstudio = { store: patchStore };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
