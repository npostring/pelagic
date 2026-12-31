import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import {
  clearAiEmbeddings,
  clearAiModelCache,
  configureAiSearch,
  getAiSearchConfig,
  getAiSearchState,
  subscribeAiSearch,
} from '../core/aiSearch';
import {
  DEFAULT_AI_MODEL_ID,
  loadPelagicSettings,
  patchPelagicSettings,
  type AiDevicePreference,
  type AiSearchSensitivity,
  type DefaultExportFormat,
} from '../core/storage';
import { PelagicLogo } from './PelagicLogo';
import {
  setLanguagePreference,
  tLang,
  useI18n,
  type LanguagePreference,
} from '../core/i18n';

interface SettingsModalProps {
  totalPhotoCount: number;
  onClose: () => void;
  onRebuildIndex: () => void;
  onResetDatabase?: () => Promise<void>;
  onNotify: (msg: string) => void;
}

type SettingsTab = 'general' | 'export' | 'storage' | 'search' | 'licenses';

export const SettingsModal: React.FC<SettingsModalProps> = ({
  totalPhotoCount,
  onClose,
  onRebuildIndex,
  onResetDatabase,
  onNotify,
}) => {
  const { t, pref: langPref } = useI18n();
  const aiState = useSyncExternalStore(subscribeAiSearch, getAiSearchState, getAiSearchState);
  const initialCfg = getAiSearchConfig();
  const saved = loadPelagicSettings();

  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [selectedLang, setSelectedLang] = useState<LanguagePreference>(langPref);
  const navItems: Array<{ id: SettingsTab; label: string }> = [
    { id: 'general', label: t('一般', 'General') },
    { id: 'export', label: t('エクスポート', 'Export') },
    { id: 'storage', label: t('ストレージ', 'Storage') },
    { id: 'search', label: t('検索・インデックス', 'Search & Index') },
    { id: 'licenses', label: t('ライセンス', 'License') },
  ];
  const [modelId, setModelId] = useState(initialCfg.modelId);
  const [device, setDevice] = useState<AiDevicePreference>(initialCfg.device);
  const [sensitivity, setSensitivity] = useState<AiSearchSensitivity>(initialCfg.sensitivity);
  const [aiAutoIndex, setAiAutoIndex] = useState<boolean>(saved.aiAutoIndex !== false);

  const [exportFormat, setExportFormat] = useState<DefaultExportFormat>(
    saved.defaultExportFormat ?? 'image/jpeg'
  );
  const [exportQuality, setExportQuality] = useState<number>(
    typeof saved.defaultExportQuality === 'number'
      ? Math.round(saved.defaultExportQuality * 100)
      : 92
  );
  const [exportMaxEdge, setExportMaxEdge] = useState<number>(
    typeof saved.defaultExportMaxEdge === 'number' ? saved.defaultExportMaxEdge : 0
  );
  const [watermarkText, setWatermarkText] = useState<string>(
    saved.defaultWatermarkText ?? ''
  );
  const [exportDir, setExportDir] = useState<string>(saved.defaultExportDir ?? '');

  const [appDataDir, setAppDataDir] = useState<string>('');
  const [confirmClearIndex, setConfirmClearIndex] = useState(false);
  const [confirmResetDb, setConfirmResetDb] = useState(false);
  const [busyAction, setBusyAction] = useState<'clearIndex' | 'clearCache' | 'resetDb' | null>(null);

  useEffect(() => {
    window.pelagicApi?.getAppDataDir?.().then((dir) => {
      if (dir) setAppDataDir(dir);
    }).catch(() => {});
  }, []);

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

  const trimmedModel = modelId.trim() || DEFAULT_AI_MODEL_ID;
  const modelChanged = trimmedModel !== initialCfg.modelId;

  const handleSave = () => {
    const cleanModel = modelId.trim() || DEFAULT_AI_MODEL_ID;
    patchPelagicSettings({
      aiModelId: cleanModel,
      aiDevice: device,
      aiSearchSensitivity: sensitivity,
      aiAutoIndex,
      defaultExportFormat: exportFormat,
      defaultExportQuality: exportQuality / 100,
      defaultExportMaxEdge: exportMaxEdge,
      defaultWatermarkText: watermarkText,
      defaultExportDir: exportDir,
    });
    setLanguagePreference(selectedLang);
    configureAiSearch({
      modelId: cleanModel,
      device,
      sensitivity,
    });
    onNotify(tLang('設定を保存しました', 'Settings saved'));
    onClose();
  };

  const handleClearIndex = async (rebuildAfter: boolean) => {
    setBusyAction('clearIndex');
    try {
      const cleanModel = modelId.trim() || DEFAULT_AI_MODEL_ID;
      patchPelagicSettings({
        aiModelId: cleanModel,
        aiDevice: device,
        aiSearchSensitivity: sensitivity,
      });
      configureAiSearch({ modelId: cleanModel, device, sensitivity });
      await clearAiEmbeddings();
      setConfirmClearIndex(false);
      if (rebuildAfter) {
        onNotify(t('インデックスを再構築します', 'Rebuilding index'));
        onClose();
        onRebuildIndex();
      } else {
        onNotify(t('検索インデックスを削除しました', 'Search index cleared'));
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearModelCache = async () => {
    setBusyAction('clearCache');
    try {
      await clearAiModelCache();
      onNotify(t('モデルキャッシュを削除しました', 'Model cache cleared'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetDatabase = async () => {
    if (!onResetDatabase) return;
    setBusyAction('resetDb');
    try {
      await onResetDatabase();
      setConfirmResetDb(false);
      onClose();
    } finally {
      setBusyAction(null);
    }
  };

  const segBtn = (active: boolean) =>
    `px-2.5 h-[26px] text-[11.5px] rounded-[3px] cursor-pointer transition-colors ${
      active
        ? 'bg-[#22334c] text-[#f1f6fc] font-medium'
        : 'text-[#8496ae] hover:text-[#d2deec]'
    }`;

  const actionBtn =
    'px-3 h-[28px] rounded-[4px] bg-[#1a2638] hover:bg-[#23334b] text-[#dbe6f4] text-[11.5px] cursor-pointer disabled:opacity-35 disabled:cursor-default transition-colors';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-[640px] max-w-full h-[420px] max-h-[85vh] bg-[#0f1622] border border-[#223148] rounded-[6px] shadow-2xl flex flex-col overflow-hidden text-[#dce6f2]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Title Bar */}
        <div className="h-[40px] shrink-0 flex items-center justify-between px-4 bg-[#0b1019] border-b border-[#1c283b] select-none">
          <span className="text-[12.5px] font-medium text-[#e8f0fa]">{t('環境設定', 'Settings')}</span>
          <button
            type="button"
            onClick={onClose}
            className="w-6 h-6 flex items-center justify-center rounded-[4px] text-[#7c8fa8] hover:text-[#eef5fc] hover:bg-[#1a2538] cursor-pointer"
            aria-label={t('閉じる', 'Close')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Main 2-Pane Body */}
        <div className="flex-1 min-h-0 flex">
          {/* Left Category Sidebar */}
          <nav className="w-[164px] shrink-0 bg-[#0b1019] border-r border-[#1c283b] py-2 px-1.5 space-y-0.5 select-none">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full px-2.5 h-[30px] rounded-[4px] text-left text-[12px] cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#1a283d] text-[#f0f6fc] font-medium'
                      : 'text-[#899bb4] hover:text-[#d8e4f2] hover:bg-[#131d2d]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Right Form Pane */}
          <div className="flex-1 min-w-0 overflow-y-auto px-6 py-5">
            {activeTab === 'general' && (
              <div className="space-y-4">
                <h2 className="text-[13px] font-medium text-[#eef4fb] pb-2 border-b border-[#1c283b]">
                  {t('一般', 'General')}
                </h2>

                <div className="grid grid-cols-[120px_1fr] items-start gap-x-4 gap-y-1">
                  <label className="text-[12px] text-[#95a7bf] pt-[5px]">
                    {t('表示言語', 'Language')}
                  </label>
                  <div className="space-y-1.5">
                    <div className="inline-flex w-fit rounded-[4px] bg-[#0a0f18] p-[2px]">
                      {(
                        [
                          ['auto', t('自動 (OS)', 'Auto (OS)')],
                          ['ja', '日本語'],
                          ['en', 'English'],
                        ] as ReadonlyArray<[LanguagePreference, string]>
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setSelectedLang(val)}
                          className={segBtn(selectedLang === val)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="text-[11px] text-[#6d8099]">
                      {t(
                        '「自動」は OS の表示言語に合わせて切り替えます。',
                        '"Auto" matches your operating system language.'
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'search' && (
              <div className="space-y-4">
                <h2 className="text-[13px] font-medium text-[#eef4fb] pb-2 border-b border-[#1c283b]">
                  {t('検索・インデックス', 'Search & Index')}
                </h2>

                {/* Model ID / URL */}
                <div className="grid grid-cols-[120px_1fr] items-start gap-x-4 gap-y-1">
                  <label className="text-[12px] text-[#95a7bf] pt-[5px]">
                    {t('モデル ID / URL', 'Model ID / URL')}
                  </label>
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={modelId}
                        onChange={(e) => setModelId(e.target.value)}
                        placeholder={DEFAULT_AI_MODEL_ID}
                        className="flex-1 min-w-0 h-[28px] px-2 rounded-[4px] bg-[#0a0f18] border border-[#24344c] text-[11.5px] text-[#eaf2fa] placeholder-[#586a82] outline-none focus:border-[#4b89dc] font-mono"
                      />
                      {trimmedModel !== DEFAULT_AI_MODEL_ID && (
                        <button
                          type="button"
                          onClick={() => setModelId(DEFAULT_AI_MODEL_ID)}
                          className="px-2 h-[28px] rounded-[4px] bg-[#1a2638] hover:bg-[#23334b] text-[#c4d3e6] text-[11px] shrink-0 cursor-pointer"
                        >
                          {t('既定', 'Default')}
                        </button>
                      )}
                    </div>
                    <div className="text-[11px] text-[#6d8099]">
                      {modelChanged
                        ? t(
                            'モデル変更後は下の「再構築」を実行してください。',
                            'Run "Rebuild" below after changing the model.'
                          )
                        : t(
                            'Hugging Face のモデル ID または URL を指定します。',
                            'Specify a Hugging Face model ID or URL.'
                          )}
                    </div>
                  </div>
                </div>

                {/* Inference Device */}
                <div className="grid grid-cols-[120px_1fr] items-center gap-x-4">
                  <label className="text-[12px] text-[#95a7bf]">
                    {t('推論デバイス', 'Device')}
                  </label>
                  <div className="inline-flex w-fit rounded-[4px] bg-[#0a0f18] p-[2px]">
                    {(
                      [
                        ['auto', t('自動', 'Auto')],
                        ['webgpu', 'WebGPU'],
                        ['wasm', 'CPU'],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setDevice(val)}
                        className={segBtn(device === val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Search Sensitivity */}
                <div className="grid grid-cols-[120px_1fr] items-center gap-x-4">
                  <label className="text-[12px] text-[#95a7bf]">
                    {t('検索ヒット傾向', 'Match Mode')}
                  </label>
                  <div className="inline-flex w-fit rounded-[4px] bg-[#0a0f18] p-[2px]">
                    {(
                      [
                        ['precision', t('精度優先', 'Strict')],
                        ['balanced', t('バランス', 'Balanced')],
                        ['recall', t('広め', 'Broad')],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setSensitivity(val)}
                        className={segBtn(sensitivity === val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Auto Index New Photos */}
                <div className="grid grid-cols-[120px_1fr] items-start gap-x-4 gap-y-1">
                  <label className="text-[12px] text-[#95a7bf] pt-[5px]">
                    {t('自動インデックス', 'Auto Index')}
                  </label>
                  <div className="space-y-1.5">
                    <div className="inline-flex w-fit rounded-[4px] bg-[#0a0f18] p-[2px]">
                      {(
                        [
                          [true, t('オン', 'On')],
                          [false, t('オフ', 'Off')],
                        ] as const
                      ).map(([val, label]) => (
                        <button
                          key={String(val)}
                          type="button"
                          onClick={() => setAiAutoIndex(val)}
                          className={segBtn(aiAutoIndex === val)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="text-[11px] text-[#6d8099]">
                      {t(
                        'インデックス作成済みの状態で写真が増えたとき、未解析分を自動で追記します。',
                        'Automatically indexes newly added photos once an index exists.'
                      )}
                    </div>
                  </div>
                </div>

                {/* Index Status & Actions */}
                <div className="grid grid-cols-[120px_1fr] items-center gap-x-4 pt-2 border-t border-[#1c283b]">
                  <span className="text-[12px] text-[#95a7bf]">
                    {t('インデックス', 'Index')}
                  </span>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] text-[#d2deec] tabular-nums">
                      {aiState.indexedCount.toLocaleString()} /{' '}
                      {Math.max(totalPhotoCount, aiState.indexedCount).toLocaleString()}{' '}
                      {t('枚', 'photos')}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {!confirmClearIndex ? (
                        <>
                          <button
                            type="button"
                            disabled={busyAction !== null || aiState.indexedCount === 0}
                            onClick={() => setConfirmClearIndex(true)}
                            className={actionBtn}
                          >
                            {t('削除', 'Clear')}
                          </button>
                          <button
                            type="button"
                            disabled={busyAction !== null || totalPhotoCount === 0}
                            onClick={() => void handleClearIndex(true)}
                            className={actionBtn}
                          >
                            {t('再構築', 'Rebuild')}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => void handleClearIndex(false)}
                            className="px-3 h-[28px] rounded-[4px] bg-[#8f2d34] hover:bg-[#a6363e] text-[#fff] text-[11.5px] cursor-pointer"
                          >
                            {t('本当に削除', 'Confirm Clear')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmClearIndex(false)}
                            className={actionBtn}
                          >
                            {t('中止', 'Cancel')}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'storage' && (
              <div className="space-y-4">
                <h2 className="text-[13px] font-medium text-[#eef4fb] pb-2 border-b border-[#1c283b]">
                  {t('ストレージ', 'Storage')}
                </h2>

                {appDataDir && (
                  <div className="grid grid-cols-[120px_1fr] items-center gap-x-4">
                    <span className="text-[12px] text-[#95a7bf]">
                      {t('データ保存先', 'Data Folder')}
                    </span>
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="flex-1 min-w-0 text-[11.5px] text-[#c2d1e4] font-mono truncate"
                        title={appDataDir}
                      >
                        {appDataDir}
                      </span>
                      <button
                        type="button"
                        onClick={() => void window.pelagicApi?.openAppDataDir?.()}
                        className={`${actionBtn} shrink-0`}
                      >
                        {t('フォルダを開く', 'Open Folder')}
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-[120px_1fr] items-center gap-x-4">
                  <span className="text-[12px] text-[#95a7bf]">
                    {t('モデルキャッシュ', 'Model Cache')}
                  </span>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] text-[#6d8099]">
                      {t(
                        '次回利用時に再ダウンロードされます',
                        'Re-downloads automatically on next use'
                      )}
                    </span>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleClearModelCache()}
                      className={`${actionBtn} shrink-0`}
                    >
                      {t('キャッシュを削除', 'Clear Cache')}
                    </button>
                  </div>
                </div>

                {onResetDatabase && (
                  <div className="grid grid-cols-[120px_1fr] items-start gap-x-4 pt-3 border-t border-[#1c283b]">
                    <span className="text-[12px] text-[#95a7bf] pt-[5px]">
                      {t('データベース', 'Database')}
                    </span>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[#6d8099] leading-relaxed">
                        {t(
                          'カタログDBとサムネイルキャッシュを初期化します（元の写真は削除されません）',
                          'Resets catalog DB and thumbnail cache (original photos are never deleted)'
                        )}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {!confirmResetDb ? (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => setConfirmResetDb(true)}
                            className={actionBtn}
                          >
                            {t('DB をリセット', 'Reset DB')}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleResetDatabase()}
                              className="px-3 h-[28px] rounded-[4px] bg-[#8f2d34] hover:bg-[#a6363e] text-[#fff] text-[11.5px] cursor-pointer disabled:opacity-40"
                            >
                              {t('本当にリセット', 'Confirm Reset')}
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => setConfirmResetDb(false)}
                              className={actionBtn}
                            >
                              {t('中止', 'Cancel')}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'export' && (
              <div className="space-y-4">
                <h2 className="text-[13px] font-medium text-[#eef4fb] pb-2 border-b border-[#1c283b]">
                  {t('エクスポート', 'Export')}
                </h2>

                <div className="grid grid-cols-[120px_1fr] items-center gap-x-4">
                  <label className="text-[12px] text-[#95a7bf]">
                    {t('既定フォーマット', 'Default Format')}
                  </label>
                  <div className="inline-flex w-fit rounded-[4px] bg-[#0a0f18] p-[2px]">
                    {(
                      [
                        ['image/jpeg', 'JPEG'],
                        ['image/png', 'PNG'],
                        ['image/webp', 'WebP'],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setExportFormat(val)}
                        className={segBtn(exportFormat === val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {exportFormat !== 'image/png' && (
                  <div className="grid grid-cols-[120px_1fr] items-center gap-x-4">
                    <label className="text-[12px] text-[#95a7bf]">
                      {t('既定品質', 'Default Quality')}
                    </label>
                    <div className="flex items-center gap-3">
                      <input
                        type="range"
                        min={60}
                        max={100}
                        step={1}
                        value={exportQuality}
                        onChange={(e) => setExportQuality(Number(e.target.value))}
                        className="flex-1 accent-[#5b93d6] cursor-pointer"
                      />
                      <span className="w-9 text-right text-[11.5px] text-[#d2deec] tabular-nums font-mono">
                        {exportQuality}%
                      </span>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-[120px_1fr] items-center gap-x-4">
                  <label className="text-[12px] text-[#95a7bf]">
                    {t('長辺リサイズ', 'Resize Long Edge')}
                  </label>
                  <select
                    value={exportMaxEdge}
                    onChange={(e) => setExportMaxEdge(Number(e.target.value))}
                    className="w-[200px] h-[28px] px-2 rounded-[4px] bg-[#0a0f18] border border-[#24344c] text-[11.5px] text-[#eaf2fa] outline-none focus:border-[#4b89dc]"
                  >
                    <option value={0}>{t('元サイズ（リサイズなし）', 'Original (No Resize)')}</option>
                    <option value={4096}>4096 px</option>
                    <option value={2560}>2560 px</option>
                    <option value={1920}>1920 px</option>
                  </select>
                </div>

                <div className="grid grid-cols-[120px_1fr] items-center gap-x-4 pt-2 border-t border-[#1c283b]">
                  <label className="text-[12px] text-[#95a7bf]">
                    {t('ウォーターマーク', 'Watermark')}
                  </label>
                  <input
                    type="text"
                    value={watermarkText}
                    onChange={(e) => setWatermarkText(e.target.value)}
                    placeholder={t('透かしテキストを入力', 'Enter watermark text')}
                    className="w-full h-[28px] px-2 rounded-[4px] bg-[#0a0f18] border border-[#24344c] text-[11.5px] text-[#eaf2fa] placeholder-[#586a82] outline-none focus:border-[#4b89dc]"
                  />
                </div>

                {window.pelagicApi?.pickExportFolderDialog && (
                  <div className="grid grid-cols-[120px_1fr] items-center gap-x-4">
                    <span className="text-[12px] text-[#95a7bf]">
                      {t('書き出し先', 'Destination')}
                    </span>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="flex-1 min-w-0 text-[11.5px] text-[#c2d1e4] font-mono truncate"
                        title={exportDir || t('未設定', 'Not set')}
                      >
                        {exportDir || (
                          <span className="text-[#6d8099] font-sans">{t('未設定', 'Not set')}</span>
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          const picked = await window.pelagicApi?.pickExportFolderDialog?.();
                          if (picked) setExportDir(picked);
                        }}
                        className={`${actionBtn} shrink-0`}
                      >
                        {t('選択…', 'Browse…')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'licenses' && (
              <div className="space-y-4 text-[11.5px] leading-relaxed text-[#b8c7dc]">
                {/* App identity header */}
                <div className="flex items-center gap-4 pb-3.5 border-b border-[#1c283b]">
                  <PelagicLogo className="w-12 h-12 shrink-0" />
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-2">
                      <span className="text-[19px] font-semibold tracking-tight text-[#f0f6fc]">
                        Pelagic
                      </span>
                      <span className="text-[11.5px] font-mono text-[#7e93ad]">v1.0.0</span>
                    </div>
                    <div className="text-[10.5px] text-[#6d8099] mt-1">
                      Copyright © 2026 DOZING WHALE · MIT License
                    </div>
                  </div>
                </div>

                {/* Third-party OSS / open data attributions */}
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-[#7e92ad]">
                    {t('サードパーティライセンス・帰属表示', 'Third-Party Licenses & Attributions')}
                  </div>
                  <div className="space-y-1.5">
                    <div className="px-2.5 py-2 rounded-[4px] bg-[#0a0f18] border border-[#1d2a3d]">
                      <div className="font-medium text-[#e4edf8]">
                        {t('Lensfun レンズキャリブレーション DB', 'Lensfun Lens Calibration DB')}
                      </div>
                      <div className="text-[10.5px] text-[#7e92ad]">
                        CC-BY-SA 3.0 — https://lensfun.github.io/
                      </div>
                    </div>
                    <div className="px-2.5 py-2 rounded-[4px] bg-[#0a0f18] border border-[#1d2a3d]">
                      <div className="font-medium text-[#e4edf8]">LibRaw (RAW Decoder)</div>
                      <div className="text-[10.5px] text-[#7e92ad]">
                        CDDL-1.0 (dual-licensed CDDL-1.0 / LGPL-2.1) — https://www.libraw.org/
                      </div>
                    </div>
                    <div className="px-2.5 py-2 rounded-[4px] bg-[#0a0f18] border border-[#1d2a3d]">
                      <div className="font-medium text-[#e4edf8]">
                        {t('地図タイル・ジオコーディング', 'Map Tiles & Geocoding')}
                      </div>
                      <div className="text-[10.5px] text-[#7e92ad]">
                        OpenStreetMap / Nominatim (ODbL 1.0) · GSI Japan (CC-BY 4.0)
                      </div>
                    </div>
                    <div className="px-2.5 py-2 rounded-[4px] bg-[#0a0f18] border border-[#1d2a3d]">
                      <div className="font-medium text-[#e4edf8]">
                        {t('AI 検索モデル・ランタイム', 'AI Search Models & Runtime')}
                      </div>
                      <div className="text-[10.5px] text-[#7e92ad]">
                        SigLIP 2 / Transformers.js / ONNX Runtime Web (Apache-2.0 / MIT)
                      </div>
                    </div>
                    <div className="px-2.5 py-2 rounded-[4px] bg-[#0a0f18] border border-[#1d2a3d]">
                      <div className="font-medium text-[#e4edf8]">
                        {t('その他ライブラリ', 'Other Libraries')}
                      </div>
                      <div className="text-[10.5px] text-[#7e92ad]">
                        React, Vite, Tailwind CSS, Lucide Icons, miniz, nlohmann/json (MIT) · SQLite (Public Domain)
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Dialog Action Bar */}
        <div className="h-[46px] shrink-0 flex items-center justify-end gap-2 px-4 bg-[#0b1019] border-t border-[#1c283b]">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 h-[28px] rounded-[4px] bg-[#1a2638] hover:bg-[#23334b] text-[#cddaea] text-[12px] cursor-pointer"
          >
            {t('キャンセル', 'Cancel')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="px-4 h-[28px] rounded-[4px] bg-[#2f6fb5] hover:bg-[#3a7ec9] text-[#f5f9ff] font-medium text-[12px] cursor-pointer"
          >
            {t('保存', 'Save')}
          </button>
        </div>
      </div>
    </div>
  );
};
