import { useEffect, useMemo, useRef } from 'react';
import { patchStore, useCompiled, usePatch } from '../store/index.ts';
import { linesForNodes } from '../lib/code.ts';
import { DiagnosticList } from './DiagnosticList.tsx';
import { exportFiles } from '../services.ts';
import { saveNotice, saveUserFile } from '../lib/saveFile.ts';
import { useNotice } from '../store/notice.ts';

export function CodePane() {
  const compiled = useCompiled();
  const { asm, diagnostics } = compiled;
  const programName = usePatch((s) => s.graph.globals.programName);
  const files = useMemo(() => exportFiles(compiled), [compiled]);
  const why = files
    ? undefined
    : "Fix the problems listed below first: this patch can't be built into a chip program yet.";
  const notice = useNotice((s) => s.show);
  const save = async (ext: 'fxc' | 'hex') => {
    if (!files) return;
    const said = saveNotice(await saveUserFile(ext, programName, files[ext]));
    if (said) notice(said);
  };
  const selected = usePatch((s) => s.selection.nodes);
  const hl = useMemo(() => new Set(linesForNodes(asm, selected)), [asm, selected]);
  const listRef = useRef<HTMLOListElement>(null);

  // Bring the first highlighted line into view when the selection changes.
  useEffect(() => {
    // Scroll only the code list (not the page) so the block's lines start at the top of the pane.
    const list = listRef.current;
    const first = list?.querySelector<HTMLElement>('.code-line.is-hl');
    if (list && first) list.scrollTop = first.offsetTop - list.offsetTop;
  }, [hl]);

  return (
    <div className="code-pane">
      <div className="code-head">
        <p className="pane-hint">
          This is the program the chip will run, generated from your blocks. Click a line to find the block
          that made it.
        </p>
        <div className="code-export" role="group" aria-label="Export">
          <button
            type="button"
            className="btn btn-small"
            disabled={!files}
            onClick={() => void save('fxc')}
            title={why ?? 'Save this code as an .fxc file. The official FXCore assembler can open it.'}
            data-testid="export-fxc"
          >
            Export .fxc
          </button>
          <button
            type="button"
            className="btn btn-small"
            disabled={!files}
            onClick={() => void save('hex')}
            title={why ?? 'Save the finished chip program as a .hex file, ready to put on a pedal.'}
            data-testid="export-hex"
          >
            Export .hex
          </button>
        </div>
      </div>
      <DiagnosticList diagnostics={diagnostics} testId="diagnostics" />
      <ol className="code" ref={listRef} aria-label="Generated assembly" data-testid="code">
        {asm.lines.map((l, i) => {
          const origin = l.origin;
          const cls = `code-line${hl.has(i) ? ' is-hl' : ''}${origin ? ' has-origin' : ''}`;
          return (
            <li
              key={i}
              className={cls}
              data-node={origin?.nodeId}
              onClick={origin ? () => patchStore.getState().setSelection([origin.nodeId]) : undefined}
              title={origin ? `From block ${origin.nodeId}` : undefined}
            >
              <span className="code-ln" aria-hidden="true">
                {i + 1}
              </span>
              <code>{l.text}</code>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
