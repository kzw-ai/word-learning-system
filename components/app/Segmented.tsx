import React, { useRef } from 'react';

/** 分段控件（同 iOS）：几个选项选一个，选中的是白色滑块。单选一组只占一个 Tab 位，方向键换 */
export default function Segmented<T extends string | number>({ label, lead, compact, options, value, onChange }: {
  label: string;
  /** 写在最前面、几项共有的字，不能点；这时每一项用 name 给读屏器念全称 */
  lead?: string;
  compact?: boolean;
  options: { value: T; label: string; name?: string; note?: string }[];
  /** 还不知道选的是哪个时传 null，都不选中 */
  value: T | null;
  onChange: (value: T) => void;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const tabStop = Math.max(0, options.findIndex(o => o.value === value));
  // 窄屏六项时收起共有的前缀，第一列跟着缩到零，六个按钮仍各有 44px。
  const spacing = compact ? 'p-1 narrow:-mx-1' : 'p-1 gap-1';
  return (
    <div role="radiogroup" aria-label={label} className={`grid auto-cols-fr grid-flow-col rounded-[18px] bg-ios-fill ${spacing} ${lead ? 'grid-cols-[auto]' : ''}`}>
      {lead && <span aria-hidden="true" className={`flex items-center text-body font-semibold text-ios-secondary ${compact ? 'w-0 overflow-hidden [@media(min-width:410px)_and_(min-height:500px)]:w-auto [@media(min-width:410px)_and_(min-height:500px)]:px-2' : 'pl-3 pr-2'}`}>{lead}</span>}
      {options.map((option, i) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={node => { buttons.current[i] = node; }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={option.name !== option.label ? option.name : undefined}
            tabIndex={i === tabStop ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={e => {
              const step = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 0;
              if (!step) return;
              e.preventDefault();
              const to = (i + step + options.length) % options.length;
              buttons.current[to]?.focus();
              onChange(options[to].value);
            }}
            className={`${option.note ? 'min-h-[56px]' : 'min-h-11'} rounded-chip flex flex-col items-center justify-center leading-tight transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ios-tint ${selected ? 'bg-ios-surface shadow-[0_1px_4px_rgba(18,21,28,0.1)] text-ios-label' : 'text-ios-secondary hover:text-ios-label'}`}
          >
            <span className="text-body leading-tight font-semibold">{option.label}</span>
            {option.note && <span className="text-note leading-tight text-ios-secondary">{option.note}</span>}
          </button>
        );
      })}
    </div>
  );
}
