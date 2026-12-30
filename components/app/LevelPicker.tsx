import React from 'react';
import Segmented from '@/components/app/Segmented';
import type { Level } from '@/src/lib/levels';

/** 选等级的分段控件（首页、设置）。词数写在控件下面，见 levelNote */
export default function LevelPicker({ levels, value, onChange }: {
  /** 给选的几级，见 useHskLevel 的 levels */
  levels: Level[];
  /** 还不知道是哪一级时是 null */
  value: Level | null;
  onChange: (level: Level) => void;
}) {
  // 五级起只写一次 HSK。六个数字在窄屏上要留足 44px，HSK 仍在读屏名称和下方的词表说明里
  const crowded = levels.length > 4;
  return (
    <Segmented
      label="Your level"
      lead={crowded ? 'HSK' : undefined}
      compact={levels.length === 6}
      value={value}
      onChange={onChange}
      options={levels.map(level => ({ value: level, label: crowded ? String(level) : `HSK ${level}`, name: `HSK ${level}` }))}
    />
  );
}
