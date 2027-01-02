import { create } from 'zustand';
import type { QuestionAnswer } from '@huaye/shared';
import type { AnswerDraft } from './question-card';

interface QuestionDraftState {
  /** callId → 每个问题填到一半的回答 */
  drafts: Record<string, AnswerDraft[] | undefined>;
  /** callId → 已提交的答案。工具结果要等一会儿才写进消息，这期间靠它显示选了什么 */
  submitted: Record<string, QuestionAnswer[] | undefined>;
  setDrafts(callId: string, drafts: AnswerDraft[]): void;
  markSubmitted(callId: string, answers: QuestionAnswer[]): void;
}

/** 不放在组件里：用户答到一半去看别的会话再回来，选过的和写过的都要还在 */
export const useQuestionDrafts = create<QuestionDraftState>((set, get) => ({
  drafts: {},
  submitted: {},
  setDrafts: (callId, drafts) => set({ drafts: { ...get().drafts, [callId]: drafts } }),
  markSubmitted: (callId, answers) => {
    const { [callId]: _done, ...drafts } = get().drafts;
    set({ drafts, submitted: { ...get().submitted, [callId]: answers } });
  },
}));
