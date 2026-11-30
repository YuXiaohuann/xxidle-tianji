import { useEffect, useRef, useState } from 'react';
import { ClipboardPaste, Download, FileJson, Puzzle, Upload, X } from 'lucide-react';
import { parseSnapshot } from '../lib/importer';
import { useStore } from '../store/useStore';
import { useUIStore } from '../store/useUIStore';
import { dateTime } from '../lib/format';

export function ImportDialog() {
  const open = useUIStore((s) => s.importOpen);
  const close = useUIStore((s) => s.closeImport);
  const pushToast = useUIStore((s) => s.pushToast);
  const importSnapshot = useStore((s) => s.importSnapshot);
  const lastImport = useStore((s) => s.lastImport);
  const [text, setText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKeyDown);
    const focusTimer = window.setTimeout(() => textRef.current?.focus(), 30);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(focusTimer);
    };
  }, [open, close]);

  if (!open) return null;

  const runImport = (raw: string) => {
    try {
      const payload = parseSnapshot(raw);
      const result = importSnapshot(payload);
      pushToast({
        kind: 'success',
        title: '导入完成',
        message: `${result.profileName}${result.marketCount ? ` · ${result.marketCount} 条行情` : ''}${result.snapshotAdded ? ' · 已保存价格快照' : ''}`,
      });
      setText('');
      close();
    } catch (error) {
      pushToast({
        kind: 'error',
        title: '导入失败',
        message: error instanceof Error ? error.message : '未知错误',
      });
    }
  };

  const onFile = (file?: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => runImport(String(reader.result ?? ''));
    reader.readAsText(file);
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label="导入数据">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <div className="page-eyebrow">IMPORT</div>
            <h2 className="mt-1 text-[18px] font-semibold">导入角色与行情</h2>
            <p className="mt-1 text-[11px] text-muted">全部计算在本地完成。导入的数据只保存在你的浏览器里。</p>
          </div>
          <button className="icon-btn" onClick={close} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div className="panel-inset rounded-xl p-3">
            <div className="flex items-center gap-2 text-[12px] text-ink">
              <Puzzle size={15} className="text-jade" />
              推荐：安装用户脚本，一键同步
            </div>
            <p className="mt-1 text-[10.5px] leading-5 text-muted">
              脚本只读取游戏页面的 WebSocket 状态（角色存档、技能、坊市行情），不发送任何游戏操作。
              在 Tampermonkey / Violentmonkey 中安装后，进入游戏，点右上角「天机阁」按钮。
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <a className="btn btn-primary" href="/xxidle-tianji.user.js" download>
                <Download size={13} /> 下载用户脚本
              </a>
              <a className="btn" href="/xxidle-tianji.user.js" target="_blank" rel="noreferrer">
                <FileJson size={13} /> 查看脚本
              </a>
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] text-muted">或者粘贴脚本导出的 JSON</span>
              <button className="btn btn-sm btn-ghost" onClick={() => fileRef.current?.click()}>
                <Upload size={12} /> 选择文件
              </button>
            </div>
            <textarea
              ref={textRef}
              className="input h-36 resize-y font-mono text-[10.5px] leading-5"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder='{"kind":"xxidle-tianji","version":1,"character":{...},"market":{...}}'
              spellCheck={false}
            />
            <input
              ref={fileRef}
              type="file"
              accept=".json,.txt,application/json"
              className="hidden"
              onChange={(event) => onFile(event.target.files?.[0])}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[10px] text-muted">
              {lastImport
                ? `上次导入：${dateTime(lastImport.at)}${lastImport.name ? ` · ${lastImport.name}` : ''}${lastImport.marketCount ? ` · ${lastImport.marketCount} 条行情` : ''}`
                : '还没有导入记录。'}
            </div>
            <div className="flex gap-2">
              <button className="btn" onClick={close}>取消</button>
              <button className="btn btn-primary" onClick={() => runImport(text)} disabled={!text.trim()}>
                <ClipboardPaste size={13} /> 导入
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
