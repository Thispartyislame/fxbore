import { useEffect, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { isUnknown } from './services.ts';
import { patchStore, useCompiled, usePatch } from './store/index.ts';
import type { LearnMode } from './lib/learnMode.ts';
import { useUi } from './store/ui.ts';
import { useControls } from './store/controls.ts';
import { meterLevel, percentText, UNKNOWN_WHY } from './lib/resources.ts';
import { Palette } from './components/Palette.tsx';
import { Canvas } from './components/Canvas.tsx';
import { Inspector } from './components/Inspector.tsx';
import { BottomDock } from './components/BottomDock.tsx';
import { PlayControls } from './components/PlayControls.tsx';
import { WelcomeDialog } from './components/WelcomeDialog.tsx';
import { NoticeToast } from './components/NoticeToast.tsx';
import { ProjectButtons } from './components/ProjectButtons.tsx';
import { useUndoShortcuts } from './lib/useUndoShortcuts.ts';
import { LessonsMenu } from './components/LessonsMenu.tsx';
import { HighlightOverlay } from './components/HighlightOverlay.tsx';
import { lessonById } from './lessons/content.ts';
import { startLesson, startTour } from './lessons/index.ts';
import { HomeButton, HomeScreen } from './components/HomeScreen.tsx';
import { SaveFirstDialog } from './components/SaveFirstDialog.tsx';
import { openHome } from './lib/home.ts';
import { confirmReplace } from './lib/project.ts';

/** The lesson a beginner starts with on first launch. */
export const FIRST_LESSON = 'u1-l1-signal-path';

type Theme = 'dark' | 'light';

const TIME_TIP =
  "Time per sample: every instruction takes a little time. The chip has a fixed amount of time to process each sample of sound. Fill this bar and the effect can't run.";

function TimeBudgetChip() {
  const { report } = useCompiled();
  if (isUnknown(report, 'insclks')) {
    return (
      <span
        className="budget-chip meter-unknown"
        title={`Time per sample: unknown. ${UNKNOWN_WHY.insclks}`}
        data-testid="budget-chip"
      >
        Time<span className="tb-long"> per sample</span> <strong>unknown</strong>
      </span>
    );
  }
  const used = report.used.insclks;
  const avail = report.available.insclks;
  return (
    <span
      className={`budget-chip meter-${meterLevel(used, avail)}`}
      title={TIME_TIP}
      data-testid="budget-chip"
    >
      Time<span className="tb-long"> per sample</span> <strong>{percentText(used, avail)}</strong>
    </span>
  );
}

export function App() {
  const learnMode = useUi((s) => s.learnMode);
  const welcomeAgain = useUi((s) => s.welcomeAgain);
  const [theme, setTheme] = useState<Theme>('dark');
  const canUndo = usePatch((s) => s.past.length > 0);
  const canRedo = usePatch((s) => s.future.length > 0);
  const programName = usePatch((s) => s.graph.globals.programName);
  // "Bypassed" takes room in the top bar: the bar makes space for it (see app.css).
  const bypassed = useControls((s) => !s.controls.enabled);
  useUndoShortcuts();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const choose = (m: LearnMode) => useUi.getState().setLearnMode(m);

  /**
   * The welcome answer (first launch, or "Show the welcome again" on Home): beginners go straight into
   * Lesson 1; experienced users get the quick tour. Unsaved work is asked about first.
   */
  const firstLaunch = async (m: LearnMode) => {
    useUi.setState({ welcomeAgain: false });
    if (!(await confirmReplace(m === 'beginner' ? 'start the first lesson' : 'take the tour'))) return;
    // Only now: a cancelled "Save first?" leaves Learn mode as it was.
    choose(m);
    useUi.setState({ home: false });
    const first = lessonById(FIRST_LESSON);
    if (m === 'beginner' && first) startLesson(first);
    else startTour();
  };

  return (
    <ReactFlowProvider>
      <div className="app">
        <header className={`topbar${bypassed ? ' is-bypassed' : ''}`}>
          <HomeButton onClick={openHome} />
          <span className="brand">FXCore Studio</span>
          <span className="program-name" title={`Program name: ${programName}`}>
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
              title={canUndo ? 'Undo (Ctrl/Cmd+Z)' : 'Nothing to undo yet'}
              aria-label="Undo"
            >
              {/* Narrow windows show only the arrow; the name stays for screen readers and the tooltip. */}
              <span className="tb-icon" aria-hidden="true">
                {'\u21B6'}
              </span>
              <span className="tb-text">Undo</span>
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => patchStore.getState().redo()}
              disabled={!canRedo}
              title={
                canRedo ? 'Redo (Shift+Ctrl/Cmd+Z)' : 'Nothing to redo: Redo brings back what Undo took away'
              }
              aria-label="Redo"
            >
              <span className="tb-icon" aria-hidden="true">
                {'\u21B7'}
              </span>
              <span className="tb-text">Redo</span>
            </button>
          </div>
          <span className="spacer" />
          <PlayControls />
          <span className="spacer" />
          {/* Learn mode keeps the top bar quiet: the chip budget lives in the (hidden) Chip usage tab. */}
          {learnMode !== 'beginner' && <TimeBudgetChip />}
          <button
            type="button"
            className={`btn toggle-btn${learnMode === 'beginner' ? ' is-on' : ''}`}
            aria-pressed={learnMode === 'beginner'}
            onClick={() => choose(learnMode === 'beginner' ? 'experienced' : 'beginner')}
            title="Learn mode adds guided lessons and extra explanations."
            aria-label={`Learn mode: ${learnMode === 'beginner' ? 'On' : 'Off'}`}
            data-testid="learn-toggle"
          >
            Learn<span className="tb-long"> mode</span>: {learnMode === 'beginner' ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            className="btn theme-btn"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {/* A sun or moon, not words: the top bar must fit a 1280 px window even with wide fonts. */}
            <span aria-hidden="true">{theme === 'dark' ? '\u2600' : '\u263E'}</span>
          </button>
        </header>
        <Palette />
        <main className="canvas" aria-label="Canvas">
          <Canvas theme={theme} />
        </main>
        <Inspector />
        <BottomDock />
        <NoticeToast />
        <WelcomeDialog
          open={learnMode === null || welcomeAgain}
          onChoose={(m) => void firstLaunch(m)}
          onDismiss={() => useUi.setState({ welcomeAgain: false })}
        />
        <HomeScreen onWelcomeAgain={() => useUi.setState({ welcomeAgain: true })} />
        <SaveFirstDialog />
        <HighlightOverlay />
      </div>
    </ReactFlowProvider>
  );
}
