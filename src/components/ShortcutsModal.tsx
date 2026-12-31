import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../core/i18n';

interface ShortcutsModalProps {
  onClose: () => void;
}

interface ShortcutGroup {
  title: string;
  items: [string, string][];
}

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ onClose }) => {
  const { t } = useI18n();

  const leftGroups: ShortcutGroup[] = [
    {
      title: t('ズーム・表示', 'Zoom & View'),
      items: [
        ['Ctrl + + / +', t('ズームイン', 'Zoom In')],
        ['Ctrl + - / -', t('ズームアウト', 'Zoom Out')],
        ['Ctrl + 0', t('画面に合わせる', 'Fit to Screen')],
        ['Ctrl + 1', t('100% 等倍表示', '100% Actual Size')],
        [t('ホイール', 'Wheel'), t('スムーズズーム（編集時）', 'Smooth Zoom (Edit)')],
        [t('Ctrl + ホイール', 'Ctrl + Wheel'), t('サムネイルサイズ変更', 'Thumbnail Size')],
        [t('拡大時ドラッグ', 'Drag (Zoomed)'), t('画像をパン移動', 'Pan Image')],
        ['F', t('フルスクリーン表示', 'Fullscreen Preview')],
        ['G', t('カタログへ切替', 'Catalog Grid')],
        ['E', t('編集画面へ切替', 'Edit View')],
      ],
    },
  ];

  const rightGroups: ShortcutGroup[] = [
    {
      title: t('比較・クロップ・回転', 'Compare, Crop & Rotate'),
      items: [
        [t('/ または \\', '/ or \\'), t('調整前プレビュー（長押し）', 'Hold for Original')],
        [';', t('調整前 / 調整後の分割比較', 'Before / After Split')],
        ['C', t('クロップを開く / 確定', 'Open / Confirm Crop')],
        ['X', t('縦横比を反転（クロップ中）', 'Flip Aspect (Cropping)')],
        ['Ctrl + R', t('右に 90° 回転', 'Rotate 90° CW')],
        ['Ctrl + Shift + R', t('左に 90° 回転', 'Rotate 90° CCW')],
      ],
    },
    {
      title: t('操作・検索・編集', 'Navigation, Search & Edit'),
      items: [
        ['Ctrl + F / K', t('検索欄にフォーカス', 'Focus Search')],
        ['Enter', t('写真を開く / クロップ確定', 'Open Photo / Confirm Crop')],
        ['Esc', t('選択解除 / カタログへ戻る', 'Clear Selection / Back')],
        ['← / →', t('前後の写真へ移動', 'Previous / Next Photo')],
        ['Ctrl + Z / Y', t('元に戻す / やり直す', 'Undo / Redo')],
        ['Ctrl + C / V', t('調整をコピー / ペースト', 'Copy / Paste Edits')],
        [t('Ctrl + クリック', 'Ctrl + Click'), t('スライダーをリセット', 'Reset Slider')],
        ['Ctrl + Enter', t('調整をすべてリセット', 'Reset All Edits')],
        ['Delete', t('選択中の写真をゴミ箱へ移動', 'Move to Trash')],
        ['Ctrl + E', t('エクスポート画面を開く', 'Open Export')],
        ['?', t('このショートカット一覧を表示', 'Show Shortcuts')],
      ],
    },
  ];

  const renderGroup = (g: ShortcutGroup) => (
    <div key={g.title} className="space-y-1">
      <div className="text-[11px] font-medium text-[#7e92ad] pb-1.5 mb-1 border-b border-[#1c283b]">
        {g.title}
      </div>
      {g.items.map(([k, desc]) => (
        <div
          key={`${g.title}-${k}`}
          className="flex items-center justify-between gap-3 py-[3px] text-[11.5px]"
        >
          <span className="text-[#c5d3e6]">{desc}</span>
          <kbd className="px-1.5 py-[2px] rounded-[3px] bg-[#141e2e] border border-[#24344c] text-[10.5px] font-mono text-[#d8e3f2] shrink-0">
            {k}
          </kbd>
        </div>
      ))}
    </div>
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 text-[12px] select-none"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[700px] max-w-[94vw] max-h-[82vh] bg-[#0e1420] border border-[#223047] rounded-[6px] shadow-[0_24px_64px_rgba(0,0,0,0.68)] overflow-hidden flex flex-col"
      >
        <div className="h-[40px] shrink-0 flex items-center justify-between px-4 bg-[#0b1019] border-b border-[#1c283b]">
          <span className="text-[12.5px] font-medium text-[#e4edf8]">
            {t('キーボードショートカット', 'Keyboard Shortcuts')}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="w-6 h-6 rounded-[4px] flex items-center justify-center text-[#7c90ab] hover:text-[#e4edf8] hover:bg-[#192436] cursor-pointer"
            title={t('閉じる', 'Close')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 grid grid-cols-1 md:grid-cols-2 gap-x-7 gap-y-5">
          <div className="space-y-5">{leftGroups.map(renderGroup)}</div>
          <div className="space-y-5">{rightGroups.map(renderGroup)}</div>
        </div>
      </div>
    </div>
  );
};
