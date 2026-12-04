import { parseTokenCount } from '@huaye/shared';
import { Input, cn, toast } from '@huaye/ui';
import { useEffect, useState, type ReactElement } from 'react';
import { formatTokenDraft } from '../lib/format';

/**
 * token 数量输入：失焦或回车时才提交，边打边存会把 "12" 这类中间值当成上限写进去。
 * 支持 300k、1m、128000、1,000,000 等写法；空值表示不设置（交给调用方解释为跟随全局 / 恢复自动）。
 */
export function TokenInput({
  value,
  onCommit,
  min,
  max,
  invalidMessage,
  placeholder,
  ariaLabel,
  className,
}: {
  value: number | undefined;
  onCommit(v: number | undefined): void;
  min: number;
  max: number;
  invalidMessage: string;
  placeholder: string;
  ariaLabel: string;
  className?: string;
}): ReactElement {
  const [draft, setDraft] = useState(formatTokenDraft(value));
  useEffect(() => setDraft(formatTokenDraft(value)), [value]);

  const empty = draft.trim() === '';
  const parsed = empty ? undefined : parseTokenCount(draft);
  const invalid = !empty && (parsed === undefined || parsed < min || parsed > max);

  const commit = () => {
    if (invalid) {
      toast.error(invalidMessage);
      setDraft(formatTokenDraft(value));
      return;
    }
    if (parsed !== value) onCommit(parsed);
    else setDraft(formatTokenDraft(value));
  };

  // 宽度放在外层：放进 <label> 的 flex 行时，直接给 input 的宽度类不生效，会把整行撑出浮层
  return (
    <div className={cn('shrink-0', className)}>
      <Input
        size="sm"
        inputMode="numeric"
        spellCheck={false}
        className="tabular-nums"
        aria-label={ariaLabel}
        placeholder={placeholder}
        invalid={invalid}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
    </div>
  );
}
