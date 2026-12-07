/**
 * "Real pedal" tab (brief §4.5): Audition / Stop / Flash to slot on a Sandbox pedal, through A4's backend.
 * Audition is the primary action; Flash is secondary and asks for confirmation first. After every write the
 * steps are A4's guides, unchanged: step 2 is always to unplug and replug the pedal (usually needed).
 *
 * In a plain browser the app can't reach USB drives, so the tab explains that and offers the program file as
 * a download with the steps to copy it onto the pedal by hand.
 */
import type { Slot } from '@fxstudio/contracts';
import {
  flashSteps,
  RAM_FILE_NAME,
  REPLUG_STEP,
  SANDBOX_NOTES,
  SANDBOX_UNVERIFIED,
  slotFileName,
  type SandboxGuide,
} from '../services.ts';
import { compileCached, usePatch } from '../store/index.ts';
import { pedalStore, usePedal } from '../store/pedal.ts';
import { useNotice } from '../store/notice.ts';
import { lessonStore } from '../lessons/index.ts';
import { saveNotice, saveUserFile } from '../lib/saveFile.ts';
import { exportFiles } from '../services.ts';
import type { PedalProblem } from '../lib/pedalErrors.ts';

const SLOTS = Array.from({ length: 16 }, (_, i) => i as Slot);

const NO_PROGRAM_WHY =
  "This patch can't be turned into a chip program yet. Fix the problems listed in the Code tab first.";

function GuideView({ guide, testId }: { guide: SandboxGuide; testId: string }) {
  return (
    <div className="pedal-guide" data-testid={testId}>
      <h4>{guide.title}</h4>
      <ol>
        {guide.steps.map((s, i) =>
          s === REPLUG_STEP ? (
            // The replug is a normal step of every write, so it stands out.
            <li key={i} className="pedal-step-key" data-testid="pedal-replug">
              <strong>{s}</strong>
            </li>
          ) : (
            <li key={i}>{s}</li>
          ),
        )}
      </ol>
    </div>
  );
}

function ProblemView({ p }: { p: PedalProblem }) {
  return (
    <div className="pedal-problem" role="alert" data-testid="pedal-problem" data-code={p.code}>
      <h4>{p.title}</h4>
      <p>{p.message}</p>
      <p>
        <strong>What to do: </strong>
        {p.next}
      </p>
      {p.detail && (
        <details className="diag-detail">
          <summary>Technical detail</summary>
          <code>{p.detail}</code>
        </details>
      )}
      <button
        type="button"
        className="btn btn-small"
        onClick={() => pedalStore.getState().dismissProblem()}
        data-testid="pedal-problem-dismiss"
      >
        OK
      </button>
    </div>
  );
}

/** "Did the light turn green?" with A4's two answers. Only these buttons ever remove a slot file. */
function AskLight({ slot, busy, lead }: { slot: Slot; busy: boolean; lead?: string }) {
  const ask = flashSteps(slot, false).ask!;
  const answer = (o: 'went-green' | 'remove-anyway') => void pedalStore.getState().answerFlash(slot, o);
  return (
    <div className="pedal-ask" data-testid={`pedal-ask-${slot}`}>
      {lead && <p className="pane-hint">{lead}</p>}
      <p>
        <strong>{ask.question}</strong>
      </p>
      <div className="pedal-buttons">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => answer('went-green')}
          data-testid="pedal-answer-green"
        >
          {ask.yes}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => answer('remove-anyway')}
          data-testid="pedal-answer-remove"
        >
          {ask.no}
        </button>
      </div>
    </div>
  );
}

function Unverified() {
  return (
    <details className="pedal-unverified" data-testid="pedal-unverified">
      <summary>Not yet checked on a real pedal</summary>
      <p className="pane-hint">
        These steps follow the pedal&apos;s published software. Nobody has tried them on a real Sandbox pedal
        yet, so a few things may turn out differently:
      </p>
      <ul>
        {SANDBOX_UNVERIFIED.map((u, i) => (
          <li key={i}>{u}</li>
        ))}
      </ul>
    </details>
  );
}

/** Browser build: no USB access. Explain, and offer the program file with the steps to copy it by hand. */
function BrowserFallback() {
  const graph = usePatch((s) => s.graph);
  const files = exportFiles(compileCached(graph));
  const notice = useNotice((s) => s.show);
  const download = async () => {
    if (!files) return;
    const said = saveNotice(await saveUserFile('hex', graph.globals.programName, files.hex));
    if (said) notice(said);
  };
  return (
    <div className="pedal-panel" data-testid="pedal-panel" data-mode="browser">
      <section className="pedal-col">
        <h3>Send to a real pedal</h3>
        <p data-testid="pedal-needs-desktop">
          Sending a program straight to a pedal needs the <strong>FXCore Studio desktop app</strong>. A web
          page isn&apos;t allowed to write to USB drives.
        </p>
        <p className="pane-hint">
          You can still download the program file and copy it onto the pedal yourself.
        </p>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!files}
          onClick={() => void download()}
          title={files ? 'Download this patch as a program file (.hex)' : NO_PROGRAM_WHY}
          data-testid="pedal-download-hex"
        >
          Download program (.hex)
        </button>
        {!files && <p className="pane-hint is-problem">{NO_PROGRAM_WHY}</p>}
      </section>
      <section className="pedal-col pedal-col-wide">
        <h3>Copy it onto a Sandbox pedal by hand</h3>
        <ol className="pedal-steps" data-testid="pedal-manual-steps">
          <li>Plug the pedal into the computer. It shows up as a USB drive.</li>
          <li>
            <strong>To try it out</strong> (nothing is saved): copy the file onto the drive and rename it to{' '}
            <code>{RAM_FILE_NAME}</code>, all lower case. To go back to the saved programs, replace it with an
            empty file of the same name.
          </li>
          <li>
            <strong>To save it into a slot</strong>: name it after the slot instead, <code>0.hex</code> to{' '}
            <code>9.hex</code>, then <code>A.hex</code> (slot 10) to <code>F.hex</code> (slot 15). Watch for
            the green light, then delete the file: while it is there, the pedal saves it again every time it
            starts.
          </li>
          <li>
            After each copy, unplug the pedal and plug it back in. This is usually needed: the pedal reads its
            program files when it starts up.
          </li>
        </ol>
        <Unverified />
      </section>
    </div>
  );
}

export function PedalPanel() {
  const desktop = usePedal((s) => s.desktop);
  return desktop ? <DesktopPedal /> : <BrowserFallback />;
}

function DesktopPedal() {
  const s = usePedal((x) => x);
  const graph = usePatch((x) => x.graph);
  const compiled = compileCached(graph);
  const image = compiled.image;
  const busy = s.busy !== null;
  const device = s.devices.find((d) => d.id === s.deviceId) ?? null;
  const store = pedalStore.getState();
  const pendingSlot = s.guide?.kind === 'flash-pending' ? s.guide.slot : null;
  const leftovers = (s.drive?.slotFiles ?? []).filter((f) => f.slot !== pendingSlot);
  const noImage = image ? undefined : NO_PROGRAM_WHY;

  const audition = async () => {
    await store.audition(image);
    if (!pedalStore.getState().problem) lessonStore.getState().markAuditioned();
  };

  return (
    <div className="pedal-panel" data-testid="pedal-panel" data-mode="desktop" data-busy={s.busy ?? ''}>
      <section className="pedal-col" aria-label="Your pedal">
        <h3>Your pedal</h3>
        <div className="pedal-device">
          <select
            value={s.deviceId ?? ''}
            disabled={busy || s.devices.length === 0}
            onChange={(e) => void store.selectDevice(e.target.value || null)}
            aria-label="Pedal"
            data-testid="pedal-device"
          >
            {s.devices.length === 0 ? (
              <option value="">{s.scanned ? 'No pedal found' : 'Not looked yet'}</option>
            ) : (
              <>
                {s.devices.length > 1 && <option value="">Pick a pedal…</option>}
                {s.devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </>
            )}
          </select>
          <button
            type="button"
            className="btn btn-small"
            disabled={busy}
            onClick={() => void store.scan()}
            data-testid="pedal-scan"
          >
            {s.busy === 'scan' ? 'Looking…' : 'Look for pedals'}
          </button>
        </div>
        {s.scanned && s.devices.length === 0 && (
          <p className="pane-hint" data-testid="pedal-none">
            Plug the pedal into the computer with a USB cable. When it shows up as a drive, press Look for
            pedals.
          </p>
        )}
        {device?.confidence === 'possible' && (
          <p className="pane-hint is-problem" data-testid="pedal-maybe">
            This drive might not be a Sandbox pedal. Only use it if you are sure it is your pedal.
          </p>
        )}
        {device && s.drive && (
          <p
            className="pane-hint"
            data-testid="pedal-state"
            data-audition={s.drive.auditionLoaded ? 'yes' : 'no'}
          >
            {s.drive.auditionLoaded
              ? 'A test program is loaded: the pedal plays it instead of its saved programs.'
              : 'No test program is loaded: the pedal plays its saved programs.'}
          </p>
        )}
        <div className="pedal-buttons">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !device || !image}
            onClick={() => void audition()}
            title={
              noImage ??
              (device
                ? "Play this patch on the pedal without saving it. The pedal's saved programs don't change."
                : 'Pick your pedal first.')
            }
            data-testid="pedal-audition"
          >
            {s.busy === 'audition' ? 'Sending…' : '▶ Audition on pedal'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !device}
            onClick={() => void store.stop()}
            title="Stop the test program: the pedal goes back to its saved programs."
            data-testid="pedal-stop"
          >
            ■ Stop audition
          </button>
        </div>
      </section>

      <section className="pedal-col" aria-label="Save into a slot">
        <h3>Save into a slot</h3>
        <label className="field">
          <span>Slot</span>
          <select
            value={s.slot}
            disabled={busy}
            onChange={(e) => store.setSlot(Number(e.target.value) as Slot)}
            data-testid="pedal-slot"
          >
            {SLOTS.map((n) => (
              <option key={n} value={n}>
                Slot {n} ({slotFileName(n)})
              </option>
            ))}
          </select>
        </label>
        {s.confirming === null ? (
          <button
            type="button"
            className="btn"
            disabled={busy || !device || !image}
            onClick={() => store.requestFlash()}
            title={
              noImage ?? (device ? 'Save this patch into the slot. Asks first.' : 'Pick your pedal first.')
            }
            data-testid="pedal-flash"
          >
            {s.busy === 'flash' ? 'Sending…' : `Flash to slot ${s.slot}…`}
          </button>
        ) : (
          <div className="pedal-confirm" role="group" aria-label="Confirm flash" data-testid="pedal-confirm">
            <p>
              Save <strong>{graph.globals.programName}</strong> into <strong>slot {s.confirming}</strong> on{' '}
              {device?.label ?? 'the pedal'}?
            </p>
            <p className="pane-hint">
              This replaces whatever is in slot {s.confirming} now. The pedal can&apos;t send its programs
              back, so the app can&apos;t show what is there.
            </p>
            <div className="pedal-buttons">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void store.confirmFlash(image)}
                data-testid="pedal-flash-confirm"
              >
                Yes, flash to slot {s.confirming}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => store.cancelFlash()}
                data-testid="pedal-flash-cancel"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        <p className="pane-hint">
          Slots are numbered 0 to 15 here, like the files the pedal reads. Your pedal&apos;s own slot numbers
          may count differently (not checked yet).
        </p>
      </section>

      <section className="pedal-col pedal-col-wide" aria-label="What to do now" data-testid="pedal-now">
        <h3>What to do now</h3>
        {/* Pinned at the top while a flash waits for the answer, so it is in view without scrolling. */}
        {s.guide?.kind === 'flash-pending' && (
          <AskLight
            slot={s.guide.slot}
            busy={busy}
            lead="Follow the steps below: replug the pedal and watch its light. Then answer:"
          />
        )}
        {s.problem && <ProblemView p={s.problem} />}
        {s.guide && <GuideView guide={s.guide.guide} testId={`pedal-guide-${s.guide.kind}`} />}
        {leftovers.length > 0 && (
          <div className="pedal-leftovers" data-testid="pedal-leftovers">
            <h4>Waiting on the pedal</h4>
            {leftovers.map((f) => (
              <div key={f.fileName}>
                <p>
                  <code>{f.fileName}</code> is still on the pedal, so it saves slot {f.slot} again every time
                  it starts.
                </p>
                <AskLight slot={f.slot} busy={busy} />
              </div>
            ))}
          </div>
        )}
        {!s.problem && !s.guide && leftovers.length === 0 && (
          <ul className="pedal-notes" data-testid="pedal-notes">
            {SANDBOX_NOTES.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        )}
        <Unverified />
      </section>
    </div>
  );
}
