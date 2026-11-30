import { useState } from 'react';

export type SortDir = 'asc' | 'desc';

/**
 * 表格点击排序状态。默认第一次点击某个新列时按 desc，
 * 文本类列通过 ascKeys 指定为 asc。
 */
export function useSort<K extends string>(
  initialKey: K,
  initialDir: SortDir = 'desc',
  ascKeys: K[] = [],
) {
  const [sortKey, setSortKey] = useState<K>(initialKey);
  const [sortDir, setSortDir] = useState<SortDir>(initialDir);

  const toggleSort = (key: K) => {
    if (key === sortKey) {
      setSortDir((value) => (value === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortKey(key);
    setSortDir(ascKeys.includes(key) ? 'asc' : 'desc');
  };

  const direction = sortDir === 'asc' ? 1 : -1;
  return { sortKey, sortDir, direction, toggleSort };
}
