#pragma once

#include "catalog_db.hpp"

#include <windows.h>
#include <nlohmann/json.hpp>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace pelagic {

std::wstring Utf8ToWide(const std::string& utf8);
std::string WideToUtf8(const std::wstring& wide);
std::string UrlDecode(const std::string& encoded);

std::string Base64Encode(const uint8_t* data, size_t size);
bool Base64Decode(const std::string& b64, std::vector<uint8_t>& out);

// Binary zero-Base64 streaming helpers for WebView2 /thumb and /photo endpoints
bool HasThumbCache(const std::string& filePath);
bool ExtractGpsFromFileHeader(const std::string& filePath, double& outLat, double& outLon);
bool GetThumbBinary(const std::string& filePath,
                    std::vector<uint8_t>& outBytes,
                    std::string& outMime,
                    bool* outGpsFound = nullptr,
                    double* outGpsLat = nullptr,
                    double* outGpsLon = nullptr);
bool GetFullPhotoBinary(const std::string& filePath,
                        std::vector<uint8_t>& outBytes,
                        std::string& outMime,
                        bool fullRes = false);

// Cancel any in-flight folder scans immediately (e.g. on database reset)
void CancelActiveScans();

// Parallel multi-threaded folder scan with 500-file streaming callback + SQLite sync
std::vector<ScannedFileInfo> ScanFolderParallelStream(
    const std::string& folderPath,
    const std::function<void(const std::vector<ScannedFileInfo>&)>& onBatch = nullptr,
    bool* outAccessible = nullptr);

// Background LRU pruner keeping %LOCALAPPDATA%\Pelagic\thumb-cache under maxBytes (default 2 GB)
void PruneThumbCache(uint64_t maxBytes = 2ULL * 1024ULL * 1024ULL * 1024ULL);

// Async-safe worker functions (can run on background threads with COM MTA)
nlohmann::json HandleCheckRawEngine();
std::string HandleGetCachedFolderIndexRaw(const std::string& folderPath);
nlohmann::json HandleLoadPhotoMeta(const std::string& filePath);
nlohmann::json HandleWriteExportFileToDir(const std::string& dirPath,
                                          const std::string& fileName,
                                          const std::string& dataUrl);

// UI-thread dialog functions (must run on main STA thread with owner HWND)
void SetUiLanguage(const std::string& lang);
nlohmann::json HandleOpenFilesDialog(HWND owner);
std::string ShowOpenFolderDialog(HWND owner);   // returns empty string if canceled
std::string ShowExportFolderDialog(HWND owner); // returns empty string if canceled
nlohmann::json HandleSaveExportFile(HWND owner, const std::string& defaultName, const std::string& dataUrl);

} // namespace pelagic
