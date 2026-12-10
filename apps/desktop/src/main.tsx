import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles/app.css';
import './styles/lessons.css';
import './styles/home.css';
import './styles/live.css';
import './styles/send-client.css';
import { App } from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { emptyGraph } from './store/patchStore.ts';
import { useUi } from './store/ui.ts';
import { lessonStore } from './lessons/index.ts';
import { patchStore } from './store/index.ts';
import { usePlayer } from './store/player.ts';
import { useControls } from './store/controls.ts';
import { assembleText, currentSimHandle } from './services.ts';
import { lastPlayerPayload, renderPlayer, setPlayerRenderer } from './lib/sendToClient.ts';

// Test/dev hook for Playwright and debugging. Not used by the app itself, and absent from release builds.
if (import.meta.env.DEV) {
  (window as unknown as { __fxstudio: unknown }).__fxstudio = {
    store: patchStore,
    player: usePlayer,
    controls: useControls,
    /** Peak (dBFS) of what reaches the speakers, after the A/B trim; null before the first Play. */
    speakerPeakDb: () => currentSimHandle()?.speakerPeakDb() ?? null,
    /** Peaks (dBFS) in the [left, right] ear after the Headphones choice; null before the first Play. */
    earPeaksDb: () => currentSimHandle()?.earPeaksDb() ?? null,
    /** Play hand-written FXCore assembly instead of the patch (null = back to the patch). */
    overrideProgram(fxc: string | null) {
      const image = fxc === null ? null : assembleText(fxc, 'override');
      if (fxc !== null && !image) throw new Error('that program did not assemble');
      usePlayer.setState({ override: image });
    },
    /** "Send to a client…": the last payload saved, the renderer in use, and a way to swap it (null = real). */
    lastPlayerPayload,
    renderPlayer,
    setPlayerRenderer,
  };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary
      onRecover={() => {
        lessonStore.getState().exit();
        patchStore.getState().load(emptyGraph());
        useUi.setState({ home: false, readOnly: false });
      }}
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
