import { useRef, useState } from 'react';
import { useReactFlow } from '@xyflow/react';
import { loadProject, ProjectLoadError, projectFromGraph, saveProject } from '../services.ts';
import { patchStore } from '../store/index.ts';
import { useNotice } from '../store/notice.ts';

function safeFileName(name: string): string {
  return (name.trim() || 'pedal').replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-') + '.fxstudio';
}

/** Save/Open `.fxstudio` through the real saveProject/loadProject. Browser download/upload for now. */
export function ProjectButtons() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [readOnly, setReadOnly] = useState(false);
  const notice = useNotice((s) => s.show);
  const { getViewport, setViewport } = useReactFlow();

  const save = () => {
    const g = patchStore.getState().graph;
    const text = saveProject(projectFromGraph(g, getViewport()));
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = safeFileName(g.globals.programName);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const open = async (file: File) => {
    try {
      const r = loadProject(await file.text());
      patchStore.getState().load(r.project.patch);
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
        onClick={save}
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
