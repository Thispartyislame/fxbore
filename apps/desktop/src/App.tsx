import { useEffect, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { FAKES } from './services.ts';
import { patchStore, useCompiled, usePatch } from './store/index.ts';
import { getLearnMode, setLearnMode, type LearnMode } from './lib/learnMode.ts';
import { meterLevel, percentText } from './lib/resources.ts';
import { Palette } from './components/Palette.tsx';
import { Canvas } from './components/Canvas.tsx';
import { Inspector } from './components/Inspector.tsx';
import { BottomDock } from './components/BottomDock.tsx';
import { WelcomeDialog } from './components/WelcomeDialog.tsx';
import { NoticeToast } from './components/NoticeToast.tsx';
import { ProjectButtons } from './components/ProjectButtons.tsx';
import { useUndoShortcuts } from './lib/useUndoShortcuts.ts';
import { LessonsMenu } from './components/LessonsMenu.tsx';
import { HighlightOverlay } from './components/HighlightOverlay.tsx';
import { lessonById } from './lessons/content.ts';
import { startLesson, startTour } from './lessons/index.ts';

/** The lesson a beginner starts with on first launch. */
export const FIRST_LESSON = 'u1-l1-signal-path';

type Theme = 'dark' | 'light';

function TimeBudgetChip() {
  const { report } = useCompiled();
  const used = report.used.insclks ?? 0;
  const avail = report.available.insclks ?? 0;
  return (
    <span
      className={`budget-chip meter-${meterLevel(used, avail)}`}
      title="Time per sample: every instruction takes a little time. The chip has a fixed amount of time to process each sample of sound. Fill this bar and the effect can't run."
      data-testid="budget-chip"
    >
      Time per sample <strong>{percentText(used, avail)}</strong>
    </span>
  );
}

export function App() {
  const [learnMode, setMode] = useState<LearnMode | null>(() => getLearnMode());
  const [theme, setTheme] = useState<Theme>('dark');
  const canUndo = usePatch((s) => s.past.length > 0);
  const canRedo = usePatch((s) => s.future.length > 0);
  const programName = usePatch((s) => s.graph.globals.programName);
  useUndoShortcuts();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const choose = (m: LearnMode) => {
    setLearnMode(m);
    setMode(m);
  };

  /** First launch: beginners go straight into Lesson 1; experienced users get the quick tour. */
  const firstLaunch = (m: LearnMode) => {
    choose(m);
    const first = lessonById(FIRST_LESSON);
    if (m === 'beginner' && first) startLesson(first);
    else startTour();
  };

  return (
    <ReactFlowProvider>
      <div className="app">
        <header className="topbar">
          <span className="brand">FXCore Studio</span>
          <span className="program-name" title="Program name">
            {programName}
          </span>
          <ProjectButtons />
          <LessonsMenu />
          <div className="topbar-group">
            <button
              type="button"
              className="btn"
              onClick={() => patchStore.getState().undo()}
              disabled={!canUndo}
              title="Undo (Ctrl/Cmd+Z)"
            >
              Undo
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => patchStore.getState().redo()}
              disabled={!canRedo}
              title="Redo (Shift+Ctrl/Cmd+Z)"
            >
              Redo
            </button>
          </div>
          <span className="spacer" />
          <TimeBudgetChip />
          {(FAKES.compiler || FAKES.audio) && (
            <span
              className="badge"
              title="The compiler and sound engine are stand-ins until the real ones are ready."
            >
              Preview build
            </span>
          )}
          <button
            type="button"
            className={`btn toggle-btn${learnMode === 'beginner' ? ' is-on' : ''}`}
            aria-pressed={learnMode === 'beginner'}
            onClick={() => choose(learnMode === 'beginner' ? 'experienced' : 'beginner')}
            title="Learn mode adds guided lessons and extra explanations."
            data-testid="learn-toggle"
          >
            Learn mode: {learnMode === 'beginner' ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {theme === 'dark' ? 'Light' : 'Dark'} theme
          </button>
        </header>
        <Palette />
        <main className="canvas" aria-label="Canvas">
          <Canvas theme={theme} />
        </main>
        <Inspector />
        <BottomDock />
        <NoticeToast />
        <WelcomeDialog open={learnMode === null} onChoose={firstLaunch} />
        <HighlightOverlay />
      </div>
    </ReactFlowProvider>
  );
}
