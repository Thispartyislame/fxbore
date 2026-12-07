import { useEffect, useRef } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useUi } from '../store/ui.ts';
import { confirmReplace, openProjectText, registerViewport, saveCurrentProject } from '../lib/project.ts';

/**
 * Hidden file picker for `.fxstudio` projects. After a file is picked (and before anything is replaced), a
 * patch with unsaved changes asks "Save first?".
 */
export function OpenProjectInput({
  inputRef,
  testId,
  onOpened,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  testId: string;
  onOpened?: () => void;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept=".fxstudio,application/json"
      hidden
      data-testid={testId}
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        void (async () => {
          const text = await f.text();
          if (!(await confirmReplace('open another patch'))) return;
          if (openProjectText(text, f.name)) onOpened?.();
        })();
      }}
    />
  );
}

/** Save/Open `.fxstudio` through the real saveProject/loadProject. Saving uses the OS dialog in the desktop app. */
export function ProjectButtons() {
  const fileRef = useRef<HTMLInputElement>(null);
  const readOnly = useUi((s) => s.readOnly);
  const { getViewport, setViewport } = useReactFlow();

  useEffect(() => {
    registerViewport(getViewport, (v) => void setViewport(v));
  }, [getViewport, setViewport]);

  return (
    <div className="topbar-group">
      <button type="button" className="btn" onClick={() => fileRef.current?.click()} data-testid="open">
        Open…
      </button>
      <button
        type="button"
        className="btn"
        onClick={() => void saveCurrentProject()}
        disabled={readOnly}
        title={
          readOnly
            ? 'This file came from a newer version of the app, so saving is turned off.'
            : 'Save as .fxstudio'
        }
        data-testid="save"
      >
        Save
      </button>
      <OpenProjectInput inputRef={fileRef} testId="open-file" />
    </div>
  );
}
