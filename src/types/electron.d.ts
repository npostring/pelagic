export type ScannedFileEntry =
  | string
  | {
      path: string;
      mtimeMs?: number;
      width?: number;
      height?: number;
      dateTakenMs?: number;
      gpsLat?: number;
      gpsLon?: number;
      locationName?: string;
      trashed?: boolean;
      exif?: Record<string, unknown>;
      edits?: Record<string, unknown>;
    };

export interface NativeFolderResult {
  folderPath: string;
  files: ScannedFileEntry[];
}

export interface NativeDropResult {
  folders: NativeFolderResult[];
  files: string[];
}

export interface PelagicNativeAPI {
  isElectron: boolean;
  isNativeShell?: boolean;
  supportsBinaryMedia?: boolean;
  platform: string;
  getThumbUrl?: (filePath: string) => string;
  getPhotoUrl?: (filePath: string) => string;
  getPhotoExportUrl?: (filePath: string) => string;
  checkRawEngine: () => Promise<{ available: boolean; engine?: string; error?: string }>;
  openFilesDialog: () => Promise<string[]>;
  openFolderDialog: () => Promise<NativeFolderResult | null>;
  getCachedFolderIndex?: (folderPath: string) => Promise<ScannedFileEntry[]>;
  scanFolder: (folderPath: string, stream?: boolean) => Promise<ScannedFileEntry[]>;
  loadPhotoMeta?: (filePath: string) => Promise<{
    filePath: string;
    name: string;
    exifBase64?: string;
    rawEngine?: 'rawpy-16bit' | 'raf-embedded' | 'standard';
    width?: number;
    height?: number;
    nativeExif?: Record<string, unknown>;
    embeddedLens?: {
      distKnots?: number[];
      distVals?: number[];
      vigKnots?: number[];
      vigVals?: number[];
      caKnots?: number[];
      caR?: number[];
      caB?: number[];
    };
  }>;
  savePhotoMeta?: (
    filePath: string,
    width: number,
    height: number,
    dateTakenMs: number,
    exifJson: string
  ) => Promise<boolean>;
  savePhotoEdits?: (filePath: string, editsJson: string) => Promise<boolean>;
  savePhotoEditsBatch?: (filePaths: string[], editsJson: string) => Promise<boolean>;
  setPhotosTrashed?: (filePaths: string[], state: number) => Promise<boolean>;
  deleteRootFolder?: (folderPath: string) => Promise<boolean>;
  setThumbGeneration?: (gen: number) => Promise<boolean>;
  prewarmThumbs?: (filePaths: string[]) => Promise<boolean>;
  savePhotoLocation?: (filePath: string, locationName: string) => Promise<boolean>;
  savePhotoEmbedding?: (filePath: string, vecB64: string) => Promise<boolean>;
  loadPhotoEmbeddings?: () => Promise<Array<{ path: string; vec: string }>>;
  clearPhotoEmbeddings?: () => Promise<boolean>;
  resetCatalogDb?: () => Promise<boolean>;
  setUiLanguage?: (lang: 'ja' | 'en') => Promise<boolean>;
  getAppDataDir?: () => Promise<string>;
  openAppDataDir?: () => Promise<boolean>;
  revealInExplorer?: (filePath: string) => Promise<boolean>;
  saveExportFile: (
    defaultName: string,
    dataUrl: string
  ) => Promise<{ saved: boolean; filePath?: string }>;
  pickExportFolderDialog?: () => Promise<string | null>;
  writeExportFileToDir?: (
    dirPath: string,
    fileName: string,
    dataUrl: string
  ) => Promise<{ saved: boolean; filePath?: string }>;
  handleDropFiles?: (files: FileList | File[]) => Promise<NativeDropResult>;
  windowMinimize?: () => Promise<boolean>;
  windowToggleMaximize?: () => Promise<boolean>;
  windowClose?: () => Promise<void>;
  windowStartDrag?: () => Promise<boolean>;
  windowIsMaximized?: () => Promise<boolean>;
}

declare global {
  interface Window {
    pelagicApi?: PelagicNativeAPI;
  }
}
