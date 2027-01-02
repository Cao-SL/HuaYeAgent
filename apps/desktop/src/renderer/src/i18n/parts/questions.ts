/** 界面文案分片：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const questionsZh = {
  'tool.ask_user.active': '正在等你回答',
  'tool.ask_user': '问了一个问题',
  'question.title': '需要你来选',
  'question.multi': '可多选',
  'question.other': '其他',
  'question.otherLabel': '其他答案：{question}',
  'question.otherPlaceholder': '自己写一个答案',
  'question.submit': '提交',
  'question.remaining': '还有 {count} 个问题没有回答',
  'question.otherEmpty': '「其他」还没有填写',
  'question.expired': '这个提问已经失效',
  'question.failed': '没有提交成功，请再试一次',
  'question.answered': '已回答',
  'question.unanswered': '没有回答',
} as const;

export const questionsEn: Record<keyof typeof questionsZh, string> = {
  'tool.ask_user.active': 'Waiting for your answer',
  'tool.ask_user': 'Asked a question',
  'question.title': 'Your choice is needed',
  'question.multi': 'Choose any',
  'question.other': 'Other',
  'question.otherLabel': 'Other answer: {question}',
  'question.otherPlaceholder': 'Write your own answer',
  'question.submit': 'Submit',
  'question.remaining': '{count} question left to answer|{count} questions left to answer',
  'question.otherEmpty': '“Other” is still empty',
  'question.expired': 'This question is no longer active',
  'question.failed': 'Couldn’t submit your answer. Try again.',
  'question.answered': 'Answered',
  'question.unanswered': 'Not answered',
};
