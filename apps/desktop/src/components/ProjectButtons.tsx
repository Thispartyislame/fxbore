import { useRef, useState } from 'react';
import { useReactFlow } from '@xyflow/react';
import { loadProject, ProjectLoadError, projectFromGraph, saveProject } from '../services.ts';
import { patchStore } from '../store/index.ts';
import { useNotice } from '../store/notice.ts';
import { saveNotice, saveUserFile } from '../lib/saveFile.ts';

/** Save/Open `.fxstudio` through the real saveProject/loadProject. Saving uses the OS dialog in the desktop app. */
export function ProjectButtons() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [readOnly, setReadOnly] = useState(false);
  const notice = useNotice((s) => s.show);
  const { getViewport, setViewport } = useReactFlow();

  const save = async () => {
    const { graph: g, snapshots } = patchStore.getState();
    const text = saveProject(projectFromGraph(g, getViewport(), snapshots));
    // Desktop app: the OS "Save as…" dialog. Browser: a download.
    const said = saveNotice(await saveUserFile('project', g.globals.programName, text));
    if (said) notice(said);
  };

  const open = async (file: File) => {
    try {
      const r = loadProject(await file.text());
      patchStore.getState().load(r.project.patch, r.project.snapshots ?? []);
      setReadOnly(r.readOnly);
      void setViewport(r.project.ui?.viewport ?? { x: 0, y: 0, zoom: 1 });
      const first = r.diagnostics[0];
      if (first) notice(first);
    } catch (e) {
      if (e instanceof ProjectLoadError) notice(e.diagnostic);
      else notice({ severity: 'error', message: "That file couldn't be opened.", detail: String(e) });
    }
  };

  return (
    <div className="topbar-group">
      <button type="button" className="btn" onClick={() => fileRef.current?.click()} data-testid="open">
        Open…
      </button>
      <button
        type="button"
        className="btn"
        onClick={() => void save()}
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
      <input
        ref={fileRef}
        type="file"
        accept=".fxstudio,application/json"
        hidden
        data-testid="open-file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void open(f);
          e.target.value = '';
        }}
      />
    </div>
  );
}
