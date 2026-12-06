import { create } from 'zustand';
import type { Diagnostic } from '@fxstudio/contracts';

/** One transient message for the user (e.g. why a wire was refused). */
export interface Notice {
  id: number;
  message: string;
  detail?: string;
  severity: Diagnostic['severity'];
  /** The lesson that explains this problem ("Learn why"). */
  lessonRef?: string;
}

interface NoticeState {
  current: Notice | null;
  show(d: Pick<Diagnostic, 'message' | 'detail' | 'severity' | 'lessonRef'>): void;
  dismiss(): void;
}

let seq = 0;

export const useNotice = create<NoticeState>()((set) => ({
  current: null,
  show(d) {
    const n: Notice = { id: ++seq, message: d.message, severity: d.severity };
    if (d.detail) n.detail = d.detail;
    if (d.lessonRef) n.lessonRef = d.lessonRef;
    set({ current: n });
  },
  dismiss() {
    set({ current: null });
  },
}));
