#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace pelagic {

struct ScannedFileInfo {
  std::string path;
  int64_t mtimeMs = 0;
};

bool InitCatalogDb();
void CloseCatalogDb();

// Bulk upsert scanned files for a root folder (preserves existing exif/edits) and prunes deleted files
void SyncFolderFilesInDb(const std::string& rootFolder,
                         const std::vector<ScannedFileInfo>& files,
                         bool pruneMissing = true);

// Fast direct JSON array builder for instant startup hydration
// Returns JSON array of {path, mtimeMs, width?, height?, dateTakenMs?, exif?, edits?}
std::string QueryFolderCatalogRawJson(const std::string& rootFolder);

// Persist parsed EXIF/dimensions for a photo
void UpsertPhotoMetaInDb(const std::string& filePath,
                         int width,
                         int height,
                         int64_t dateTakenMs,
                         const std::string& exifJson);

// Persist GPS coordinates (and mark photo as GPS-checked so background scanner skips it)
void UpsertPhotoGpsInDb(const std::string& filePath, bool hasGps, double lat, double lon);
bool HasPhotoGpsCheckedInDb(const std::string& filePath);
void SavePhotoLocationInDb(const std::string& filePath, const std::string& locationName);

// Persist edit parameters for a photo (no 5MB localStorage limit!)
void SavePhotoEditsInDb(const std::string& filePath, const std::string& editsJson);
void SavePhotoEditsBatchInDb(const std::vector<std::string>& filePaths,
                             const std::string& editsJson);

// Persist trash state (0 = active, 1 = in trash, 2 = emptied from catalog)
void SetPhotosTrashedInDb(const std::vector<std::string>& filePaths, int trashedState);
std::vector<std::string> QueryDismissedPathsInDb(const std::string& rootFolder);

// Persist & load quantized int8 AI semantic search embeddings (base64)
void SavePhotoEmbeddingInDb(const std::string& filePath, const std::string& embeddingB64);
std::string QueryAllPhotoEmbeddingsRawJson();
void ClearAllPhotoEmbeddingsInDb();

// Remove all entries under a root folder when unregistered
void DeleteRootFolderInDb(const std::string& rootFolder);

// Wipe all rows in the catalog database and reclaim disk space (original photo files are never touched)
void ResetCatalogDbInDb();

} // namespace pelagic
