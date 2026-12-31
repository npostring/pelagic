import {
  createDefaultEdits,
  type AlbumItem,
  type EditParams,
  type PresetItem,
} from '../types/photo';
import type { CatalogThumbSize } from './catalogQuery';

const CUSTOM_PRESETS_KEY = 'pelagic_custom_presets_v1';
const LEGACY_PRESETS_KEY = 'luminafuji_custom_presets_v1';
const SETTINGS_KEY = 'pelagic_settings_v1';
const PHOTO_EDITS_KEY = 'pelagic_photo_edits_v2';

try {
  localStorage.removeItem('pelagic_photo_edits_v1');
} catch {
  // ignore
}

// Shared immutable defaults for unedited native photos (avoids 20,000x structuredClone on startup!)
export const SHARED_DEFAULT_EDITS: EditParams = createDefaultEdits();
export const SHARED_DEFAULT_HISTORY: EditParams[] = [SHARED_DEFAULT_EDITS];
export const SHARED_EMPTY_ALBUMS: string[] = [];

const DEFAULT_EDITS_JSON_REF = JSON.stringify(SHARED_DEFAULT_EDITS);

export function hasNonDefaultEdits(edits: EditParams): boolean {
  if (edits === SHARED_DEFAULT_EDITS) return false;
  return JSON.stringify(edits) !== DEFAULT_EDITS_JSON_REF;
}

export type CatalogSortBy = 'date' | 'name' | 'relevance';
export type CatalogSortOrder = 'desc' | 'asc';
export type AiDevicePreference = 'auto' | 'webgpu' | 'wasm';
export type AiSearchSensitivity = 'precision' | 'balanced' | 'recall';
export type DefaultExportFormat = 'image/jpeg' | 'image/png' | 'image/webp';

export const DEFAULT_AI_MODEL_ID = 'onnx-community/siglip2-so400m-patch14-384-ONNX';

export interface PelagicSettings {
  thumbSize: CatalogThumbSize;
  sortBy: CatalogSortBy;
  sortOrder?: CatalogSortOrder;
  showFilmstrip: boolean;
  albums: AlbumItem[];
  albumPhotoPaths?: Record<string, string[]>;
  savedFolderPaths: string[];
  selectedExts?: string[];
  lastCatalogFilter?: { type: string; name?: string; id?: string };
  catalogScrollByFilter?: Record<string, number>;
  aiModelId?: string;
  aiDevice?: AiDevicePreference;
  aiSearchSensitivity?: AiSearchSensitivity;
  aiAutoIndex?: boolean;
  defaultExportFormat?: DefaultExportFormat;
  defaultExportQuality?: number;
  defaultExportMaxEdge?: number;
  defaultWatermarkText?: string;
  defaultExportDir?: string;
}

export function loadPelagicSettings(): Partial<PelagicSettings> {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function savePelagicSettings(settings: PelagicSettings): void {
  try {
    const merged = { ...loadPelagicSettings(), ...settings };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  } catch {
    // ignore quota error
  }
}

export function patchPelagicSettings(patch: Partial<PelagicSettings>): void {
  try {
    const merged = { ...loadPelagicSettings(), ...patch };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  } catch {
    // ignore quota error
  }
}

export function loadSavedPhotoEditsMap(): Record<string, Partial<EditParams>> {
  try {
    const raw = localStorage.getItem(PHOTO_EDITS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const lastPersistedByPath = new Map<string, string>();

export function persistPhotoEditsForPath(filePath: string, edits: EditParams): void {
  if (!filePath) return;
  const isEdited = hasNonDefaultEdits(edits);
  const serialized = isEdited ? JSON.stringify(edits) : '';
  if (lastPersistedByPath.get(filePath) === serialized) return;
  lastPersistedByPath.set(filePath, serialized);

  // Primary: persist to SQLite catalog.db (unlimited photo count, zero localStorage 5MB cap!)
  if (window.pelagicApi?.savePhotoEdits) {
    void window.pelagicApi.savePhotoEdits(filePath, serialized);
  }

  try {
    const map = loadSavedPhotoEditsMap();
    if (!isEdited) {
      delete map[filePath];
    } else {
      map[filePath] = edits;
      const keys = Object.keys(map);
      if (keys.length > 250) {
        delete map[keys[0]];
      }
    }
    localStorage.setItem(PHOTO_EDITS_KEY, JSON.stringify(map));
  } catch {
    // ignore quota error
  }
}

export function persistPhotoEditsBatchForPaths(filePaths: string[], edits: EditParams): void {
  const validPaths = filePaths.filter(Boolean);
  if (validPaths.length === 0) return;
  const isEdited = hasNonDefaultEdits(edits);
  const serialized = isEdited ? JSON.stringify(edits) : '';
  for (const fp of validPaths) {
    lastPersistedByPath.set(fp, serialized);
  }

  if (window.pelagicApi?.savePhotoEditsBatch) {
    void window.pelagicApi.savePhotoEditsBatch(validPaths, serialized);
  } else if (window.pelagicApi?.savePhotoEdits) {
    for (const fp of validPaths) {
      void window.pelagicApi.savePhotoEdits(fp, serialized);
    }
  }

  try {
    const map = loadSavedPhotoEditsMap();
    for (const fp of validPaths) {
      if (!isEdited) {
        delete map[fp];
      } else {
        map[fp] = edits;
      }
    }
    const keys = Object.keys(map);
    while (keys.length > 250) {
      const oldest = keys.shift();
      if (oldest) delete map[oldest];
    }
    localStorage.setItem(PHOTO_EDITS_KEY, JSON.stringify(map));
  } catch {
    // ignore quota error
  }
}

export function loadCustomPresets(): PresetItem[] {
  try {
    const raw =
      localStorage.getItem(CUSTOM_PRESETS_KEY) ?? localStorage.getItem(LEGACY_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function persistCustomPresets(all: PresetItem[]): void {
  try {
    localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(all.filter((p) => !p.isBuiltIn)));
  } catch {
    // ignore quota error
  }
}
