import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { PlayerControlLabel } from '@fxstudio/contracts';
import { useCompiled, usePatch, patchStore } from '../store/index.ts';
import { useControls } from '../store/controls.ts';
import { useNotice } from '../store/notice.ts';
import { useUi } from '../store/ui.ts';
import type { Recipe } from '../lib/recipes.ts';
import {
  ALL_CONTROLS,
  buildPlayerPayload,
  controlKey,
  controlName,
  defaultControlLabels,
  LABEL_MAX,
  NOTES_MAX,
  TITLE_MAX,
  type PlayerControl,
} from '../lib/playerPayload.ts';
import { savePlayerFile, sendNotice } from '../lib/sendToClient.ts';
import { asmText } from '../services.ts';
import { drivesUserOutputs } from '../lib/binding.ts';

/** "Pot 6, Switch 4 and Switch 5" */
function listOf(names: string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * One label: a one-line box that wraps and grows instead of hiding the end of a long label (the example
 * pedals' labels run to 60 characters). Enter doesn't add a line; it saves, like the other fields.
 */
function LabelField({
  value,
  onChange,
  testId,
}: {
  value: string;
  onChange: (v: string) => void;
  testId: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = `${t.scrollHeight + t.offsetHeight - t.clientHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      rows={1}
      className="send-client-label-input"
      value={value}
      maxLength={LABEL_MAX}
      onChange={(e) => onChange(e.target.value.replace(/\s*\n\s*/g, ' '))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.form?.requestSubmit();
        }
      }}
      data-testid={testId}
    />
  );
}

/**
 * "Send to a client…" (ADR-027): name the player, write a note, check the labels beside the controls, then
 * save one .html file the client opens in Chrome or Edge. Esc or Cancel closes without saving.
 */
export function SendToClientDialog({
  open,
  onClose,
  recipe,
}: {
  open: boolean;
  onClose: () => void;
  recipe?: Recipe | undefined;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const graph = usePatch((s) => s.graph);
  const compiled = useCompiled();
  const learn = useUi((s) => s.learnMode === 'beginner');
  const notice = useNotice((s) => s.show);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [labels, setLabels] = useState<PlayerControlLabel[]>([]);
  const [busy, setBusy] = useState(false);
  /** Why the last "Save player file…" failed, shown in the dialog (null: nothing to say). */
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);
  const id = useId();

  // Each time it opens: the patch's name and fresh labels (the note is kept, in case they reopen to fix it).
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open) {
      const g = patchStore.getState().graph;
      setTitle(g.globals.programName.slice(0, TITLE_MAX));
      setLabels(defaultControlLabels(g, compiled, recipe));
      setBusy(false);
      setError(null);
      if (!d.open) d.showModal?.();
    } else if (d.open) d.close();
    // Only when it opens or closes: the patch can't change while this modal dialog is up.
  }, [open]);

  const usesLeds = drivesUserOutputs(asmText(compiled.asm));
  const used = new Set(labels.filter((l) => l.label.trim()).map((l) => controlKey(l.control)));
  const unused = ALL_CONTROLS.filter((c) => c.kind !== 'footswitch' && !used.has(controlKey(c))).map(
    controlName,
  );
  const setLabel = (c: PlayerControl, text: string) =>
    setLabels((ls) => ls.map((l) => (controlKey(l.control) === controlKey(c) ? { ...l, label: text } : l)));

  const save = async () => {
    const payload = buildPlayerPayload({
      graph,
      compiled,
      controls: useControls.getState().controls,
      title,
      notes,
      labels,
    });
    if (!payload) return;
    setBusy(true);
    setError(null);
    const r = await savePlayerFile(payload);
    setBusy(false);
    const said = sendNotice(r);
    if (!said) return;
    if (said.severity === 'error') {
      // Stay open and say why here, next to the button they pressed.
      setError(said.detail ? { message: said.message, detail: said.detail } : { message: said.message });
      return;
    }
    notice(said);
    onClose();
  };

  return (
    <dialog
      ref={ref}
      className="send-client"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-intro`}
      onCancel={(e) => {
        // Esc = Cancel.
        e.preventDefault();
        onClose();
      }}
      data-testid="send-client-dialog"
    >
      {open && (
        <form
          className="send-client-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void save();
          }}
        >
          <h2 id={`${id}-title`}>Send to a client</h2>
          <p id={`${id}-intro`} className="send-client-intro">
            This makes a test player: one web page file with your pedal&rsquo;s sound inside. Your client
            opens it, turns the knobs and plays through it.
          </p>
          {learn && (
            <p className="send-client-learn" data-testid="send-client-learn">
              The player is the Simulator in a file: the same chip program, playing on the same simulated
              chip.
            </p>
          )}
          <div className="send-client-cols">
            <div className="send-client-col">
              <label className="send-client-field">
                <span>Name</span>
                <input
                  type="text"
                  value={title}
                  maxLength={TITLE_MAX}
                  onChange={(e) => setTitle(e.target.value)}
                  autoFocus
                  data-testid="send-client-title"
                />
              </label>
              <label className="send-client-field">
                <span>
                  Notes for your client <span className="send-client-optional">(optional)</span>
                </span>
                <textarea
                  value={notes}
                  maxLength={NOTES_MAX}
                  rows={4}
                  placeholder="What should they listen for?"
                  onChange={(e) => setNotes(e.target.value)}
                  aria-describedby={`${id}-notes-count`}
                  data-testid="send-client-notes"
                />
                <small id={`${id}-notes-count`} className="send-client-count">
                  {notes.length} of {NOTES_MAX} characters. Shown as plain text.
                </small>
              </label>
              <div className="send-client-gets">
                <h3>What they get</h3>
                <ul data-testid="send-client-included">
                  <li>
                    The pedal: Pots 1&ndash;6, Switches 1&ndash;5, Tap and the footswitch
                    {usesLeds ? ', and the two lights' : ''}.
                  </li>
                  <li>Sounds to play through it: built-in sounds, their own audio file, or live guitar.</li>
                  <li>Headphones: both ears, left or right, and an output meter.</li>
                </ul>
                <p className="send-client-private" data-testid="send-client-private">
                  They get the sound only: your patch design and code stay with you.
                </p>
              </div>
            </div>
            <fieldset className="send-client-col send-client-labels" data-testid="send-client-labels">
              <legend>Words beside the controls</legend>
              <p className="send-client-help">
                Say what each one does. Leave a box empty to show that control as not used.
              </p>
              {labels.map((l) => {
                const key = controlKey(l.control);
                return (
                  <label key={key} className="send-client-label-row">
                    <span>{controlName(l.control)}</span>
                    <LabelField
                      value={l.label}
                      onChange={(v) => setLabel(l.control, v)}
                      testId={`send-client-label-${key}`}
                    />
                  </label>
                );
              })}
              {unused.length > 0 && (
                <p className="send-client-help" data-testid="send-client-unused">
                  Shown as not used: {listOf(unused)}.
                </p>
              )}
            </fieldset>
          </div>
          {error && (
            <div className="send-client-error" role="alert" data-testid="send-client-error">
              <p>{error.message}</p>
              {error.detail && (
                <details>
                  <summary>Technical detail</summary>
                  <p className="mono">{error.detail}</p>
                </details>
              )}
            </div>
          )}
          <div className="send-client-actions">
            <span className="spacer" />
            <button type="button" className="btn" onClick={onClose} data-testid="send-client-cancel">
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy} data-testid="send-client-save">
              {busy ? 'Saving…' : 'Save player file…'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
