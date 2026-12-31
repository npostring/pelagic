#include "catalog_db.hpp"
#include "bridge.hpp"

#include <windows.h>
#include <shlobj.h>
#include <sqlite3.h>
#include <nlohmann/json.hpp>

#include <mutex>
#include <unordered_set>

namespace pelagic {

namespace {

std::mutex g_dbMutex;
sqlite3* g_db = nullptr;

std::string NormalizeKey(const std::string& s) {
  std::string out = s;
  while (!out.empty() && (out.back() == '\\' || out.back() == '/')) out.pop_back();
  return out;
}

void AppendJsonEscaped(std::string& out, const char* s) {
  out.push_back('"');
  if (s) {
    for (const unsigned char* p = reinterpret_cast<const unsigned char*>(s); *p; ++p) {
      unsigned char c = *p;
      switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\b': out += "\\b"; break;
        case '\f': out += "\\f"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
          if (c < 0x20) {
            char buf[8];
            snprintf(buf, sizeof(buf), "\\u%04x", c);
            out += buf;
          } else {
            out.push_back(static_cast<char>(c));
          }
      }
    }
  }
  out.push_back('"');
}

} // namespace

bool InitCatalogDb() {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (g_db) return true;

  PWSTR localAppData = nullptr;
  std::wstring dbDir;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &localAppData)) &&
      localAppData) {
    dbDir = std::wstring(localAppData) + L"\\Pelagic";
    CoTaskMemFree(localAppData);
  } else {
    return false;
  }
  SHCreateDirectoryExW(nullptr, dbDir.c_str(), nullptr);
  const std::wstring dbPathW = dbDir + L"\\catalog.db";
  std::string dbPathUtf8 = WideToUtf8(dbPathW);

  const char* initSql = R"SQL(
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;
    CREATE TABLE IF NOT EXISTS photos (
      path TEXT PRIMARY KEY,
      root_folder TEXT NOT NULL DEFAULT '',
      mtime_ms INTEGER NOT NULL DEFAULT 0,
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      date_taken_ms INTEGER NOT NULL DEFAULT 0,
      exif_json TEXT NOT NULL DEFAULT '',
      edits_json TEXT NOT NULL DEFAULT '',
      gps_lat REAL,
      gps_lon REAL,
      gps_checked INTEGER NOT NULL DEFAULT 0,
      location_name TEXT NOT NULL DEFAULT '',
      trashed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_photos_root ON photos(root_folder);
  )SQL";

  auto openAndInit = [&]() -> bool {
    if (sqlite3_open_v2(dbPathUtf8.c_str(), &g_db,
                        SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX,
                        nullptr) != SQLITE_OK) {
      if (g_db) {
        sqlite3_close(g_db);
        g_db = nullptr;
      }
      return false;
    }
    sqlite3_busy_timeout(g_db, 5000);
    char* errMsg = nullptr;
    if (sqlite3_exec(g_db, initSql, nullptr, nullptr, &errMsg) != SQLITE_OK) {
      if (errMsg) sqlite3_free(errMsg);
      sqlite3_close(g_db);
      g_db = nullptr;
      return false;
    }
    return true;
  };

  if (!openAndInit()) {
    // Auto-recover from corrupted catalog.db (e.g. sudden power loss) by quarantining & recreating it
    MoveFileExW(dbPathW.c_str(), (dbPathW + L".corrupt").c_str(), MOVEFILE_REPLACE_EXISTING);
    DeleteFileW((dbPathW + L"-wal").c_str());
    DeleteFileW((dbPathW + L"-shm").c_str());
    if (!openAndInit()) {
      return false;
    }
  }
  // Safe additive migrations for existing catalog.db files (ignore duplicate-column errors)
  sqlite3_exec(g_db, "ALTER TABLE photos ADD COLUMN gps_lat REAL;", nullptr, nullptr, nullptr);
  sqlite3_exec(g_db, "ALTER TABLE photos ADD COLUMN gps_lon REAL;", nullptr, nullptr, nullptr);
  sqlite3_exec(g_db, "ALTER TABLE photos ADD COLUMN gps_checked INTEGER NOT NULL DEFAULT 0;", nullptr, nullptr, nullptr);
  sqlite3_exec(g_db, "ALTER TABLE photos ADD COLUMN location_name TEXT NOT NULL DEFAULT '';", nullptr, nullptr, nullptr);
  sqlite3_exec(g_db, "ALTER TABLE photos ADD COLUMN ai_embedding TEXT NOT NULL DEFAULT '';", nullptr, nullptr, nullptr);
  sqlite3_exec(g_db, "ALTER TABLE photos ADD COLUMN trashed INTEGER NOT NULL DEFAULT 0;", nullptr, nullptr, nullptr);

  // One-time cleanup (user_version < 2): clear stale edits_json that contained auto-applied filmSimulation
  sqlite3_stmt* verStmt = nullptr;
  int userVersion = 0;
  if (sqlite3_prepare_v2(g_db, "PRAGMA user_version;", -1, &verStmt, nullptr) == SQLITE_OK) {
    if (sqlite3_step(verStmt) == SQLITE_ROW) {
      userVersion = sqlite3_column_int(verStmt, 0);
    }
    sqlite3_finalize(verStmt);
  }
  if (userVersion < 2) {
    sqlite3_exec(g_db, "UPDATE photos SET edits_json = ''; PRAGMA user_version = 2;", nullptr, nullptr, nullptr);
  }
  return true;
}

void CloseCatalogDb() {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (g_db) {
    sqlite3_close(g_db);
    g_db = nullptr;
  }
}

void SyncFolderFilesInDb(const std::string& rootFolder,
                         const std::vector<ScannedFileInfo>& files,
                         bool pruneMissing) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db) return;

  const std::string normRoot = NormalizeKey(rootFolder);
  sqlite3_exec(g_db, "BEGIN IMMEDIATE;", nullptr, nullptr, nullptr);

  sqlite3_stmt* upsertStmt = nullptr;
  const char* upsertSql =
      "INSERT INTO photos(path, root_folder, mtime_ms) VALUES(?1, ?2, ?3) "
      "ON CONFLICT(path) DO UPDATE SET root_folder = excluded.root_folder, mtime_ms = excluded.mtime_ms;";

  if (sqlite3_prepare_v2(g_db, upsertSql, -1, &upsertStmt, nullptr) == SQLITE_OK) {
    for (const auto& f : files) {
      sqlite3_reset(upsertStmt);
      sqlite3_clear_bindings(upsertStmt);
      sqlite3_bind_text(upsertStmt, 1, f.path.c_str(), static_cast<int>(f.path.size()), SQLITE_TRANSIENT);
      sqlite3_bind_text(upsertStmt, 2, normRoot.c_str(), static_cast<int>(normRoot.size()), SQLITE_TRANSIENT);
      sqlite3_bind_int64(upsertStmt, 3, f.mtimeMs);
      sqlite3_step(upsertStmt);
    }
    sqlite3_finalize(upsertStmt);
  }

  if (pruneMissing && !normRoot.empty()) {
    std::unordered_set<std::string> present;
    present.reserve(files.size() * 2 + 16);
    for (const auto& f : files) present.insert(f.path);

    std::vector<std::string> toDelete;
    sqlite3_stmt* selStmt = nullptr;
    if (sqlite3_prepare_v2(g_db, "SELECT path FROM photos WHERE root_folder = ?1 AND trashed != 2;", -1, &selStmt, nullptr) == SQLITE_OK) {
      sqlite3_bind_text(selStmt, 1, normRoot.c_str(), static_cast<int>(normRoot.size()), SQLITE_TRANSIENT);
      while (sqlite3_step(selStmt) == SQLITE_ROW) {
        const char* p = reinterpret_cast<const char*>(sqlite3_column_text(selStmt, 0));
        if (p && present.find(p) == present.end()) {
          toDelete.emplace_back(p);
        }
      }
      sqlite3_finalize(selStmt);
    }

    if (!toDelete.empty()) {
      sqlite3_stmt* delStmt = nullptr;
      if (sqlite3_prepare_v2(g_db, "DELETE FROM photos WHERE path = ?1;", -1, &delStmt, nullptr) == SQLITE_OK) {
        for (const auto& p : toDelete) {
          sqlite3_reset(delStmt);
          sqlite3_bind_text(delStmt, 1, p.c_str(), static_cast<int>(p.size()), SQLITE_TRANSIENT);
          sqlite3_step(delStmt);
        }
        sqlite3_finalize(delStmt);
      }
    }
  }

  sqlite3_exec(g_db, "COMMIT;", nullptr, nullptr, nullptr);
}

std::string QueryFolderCatalogRawJson(const std::string& rootFolder) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db) return "[]";

  const std::string normRoot = NormalizeKey(rootFolder);
  sqlite3_stmt* stmt = nullptr;
  const char* sql =
      "SELECT path, mtime_ms, width, height, date_taken_ms, exif_json, edits_json, "
      "gps_lat, gps_lon, location_name, trashed "
      "FROM photos WHERE root_folder = ?1 AND trashed != 2 "
      "ORDER BY CASE WHEN date_taken_ms > 0 THEN date_taken_ms ELSE mtime_ms END DESC;";

  if (sqlite3_prepare_v2(g_db, sql, -1, &stmt, nullptr) != SQLITE_OK) {
    return "[]";
  }
  sqlite3_bind_text(stmt, 1, normRoot.c_str(), static_cast<int>(normRoot.size()), SQLITE_TRANSIENT);

  std::string out;
  out.reserve(64 * 1024);
  out.push_back('[');
  bool first = true;

  while (sqlite3_step(stmt) == SQLITE_ROW) {
    if (!first) out.push_back(',');
    first = false;

    const char* path = reinterpret_cast<const char*>(sqlite3_column_text(stmt, 0));
    int64_t mtimeMs = sqlite3_column_int64(stmt, 1);
    int w = sqlite3_column_int(stmt, 2);
    int h = sqlite3_column_int(stmt, 3);
    int64_t dateTakenMs = sqlite3_column_int64(stmt, 4);
    const char* exifJson = reinterpret_cast<const char*>(sqlite3_column_text(stmt, 5));
    const char* editsJson = reinterpret_cast<const char*>(sqlite3_column_text(stmt, 6));
    const bool hasGps = sqlite3_column_type(stmt, 7) != SQLITE_NULL &&
                        sqlite3_column_type(stmt, 8) != SQLITE_NULL;
    const double gpsLat = hasGps ? sqlite3_column_double(stmt, 7) : 0.0;
    const double gpsLon = hasGps ? sqlite3_column_double(stmt, 8) : 0.0;
    const char* locName = reinterpret_cast<const char*>(sqlite3_column_text(stmt, 9));
    const int trashedState = sqlite3_column_int(stmt, 10);

    out += "{\"path\":";
    AppendJsonEscaped(out, path);
    out += ",\"mtimeMs\":";
    out += std::to_string(mtimeMs);
    if (trashedState == 1) {
      out += ",\"trashed\":true";
    }
    if (w > 0 && h > 0) {
      out += ",\"width\":";
      out += std::to_string(w);
      out += ",\"height\":";
      out += std::to_string(h);
    }
    if (dateTakenMs > 0) {
      out += ",\"dateTakenMs\":";
      out += std::to_string(dateTakenMs);
    }
    if (hasGps && (gpsLat != 0.0 || gpsLon != 0.0)) {
      char gpsBuf[96]{};
      snprintf(gpsBuf, sizeof(gpsBuf), ",\"gpsLat\":%.6f,\"gpsLon\":%.6f", gpsLat, gpsLon);
      out += gpsBuf;
    }
    if (locName && locName[0] != '\0') {
      out += ",\"locationName\":";
      AppendJsonEscaped(out, locName);
    }
    if (exifJson && exifJson[0] == '{') {
      out += ",\"exif\":";
      out += exifJson;
    }
    if (editsJson && editsJson[0] == '{') {
      out += ",\"edits\":";
      out += editsJson;
    }
    out.push_back('}');
  }

  sqlite3_finalize(stmt);
  out.push_back(']');
  return out;
}

void UpsertPhotoMetaInDb(const std::string& filePath,
                         int width,
                         int height,
                         int64_t dateTakenMs,
                         const std::string& exifJson) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db || filePath.empty()) return;

  sqlite3_stmt* stmt = nullptr;
  const char* sql =
      "INSERT INTO photos(path, width, height, date_taken_ms, exif_json) "
      "VALUES(?1, ?2, ?3, ?4, ?5) "
      "ON CONFLICT(path) DO UPDATE SET "
      "width = CASE "
      "  WHEN excluded.width > 0 AND (length(excluded.exif_json) > 2 OR width <= 0 OR excluded.width > width) "
      "  THEN excluded.width ELSE width END, "
      "height = CASE "
      "  WHEN excluded.height > 0 AND (length(excluded.exif_json) > 2 OR height <= 0 OR excluded.height > height) "
      "  THEN excluded.height ELSE height END, "
      "date_taken_ms = CASE WHEN excluded.date_taken_ms > 0 THEN excluded.date_taken_ms ELSE date_taken_ms END, "
      "exif_json = CASE WHEN length(excluded.exif_json) > 2 THEN excluded.exif_json ELSE exif_json END;";

  if (sqlite3_prepare_v2(g_db, sql, -1, &stmt, nullptr) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, filePath.c_str(), static_cast<int>(filePath.size()), SQLITE_TRANSIENT);
    sqlite3_bind_int(stmt, 2, width);
    sqlite3_bind_int(stmt, 3, height);
    sqlite3_bind_int64(stmt, 4, dateTakenMs);
    sqlite3_bind_text(stmt, 5, exifJson.c_str(), static_cast<int>(exifJson.size()), SQLITE_TRANSIENT);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
  }
}

void UpsertPhotoGpsInDb(const std::string& filePath, bool hasGps, double lat, double lon) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db || filePath.empty()) return;

  sqlite3_stmt* stmt = nullptr;
  const char* sql =
      "INSERT INTO photos(path, gps_lat, gps_lon, gps_checked) VALUES(?1, ?2, ?3, 1) "
      "ON CONFLICT(path) DO UPDATE SET "
      "gps_lat = CASE WHEN excluded.gps_lat IS NOT NULL THEN excluded.gps_lat ELSE gps_lat END, "
      "gps_lon = CASE WHEN excluded.gps_lon IS NOT NULL THEN excluded.gps_lon ELSE gps_lon END, "
      "gps_checked = 1;";

  if (sqlite3_prepare_v2(g_db, sql, -1, &stmt, nullptr) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, filePath.c_str(), static_cast<int>(filePath.size()), SQLITE_TRANSIENT);
    if (hasGps) {
      sqlite3_bind_double(stmt, 2, lat);
      sqlite3_bind_double(stmt, 3, lon);
    } else {
      sqlite3_bind_null(stmt, 2);
      sqlite3_bind_null(stmt, 3);
    }
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
  }
}

bool HasPhotoGpsCheckedInDb(const std::string& filePath) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db || filePath.empty()) return true;
  sqlite3_stmt* stmt = nullptr;
  bool checked = false;
  if (sqlite3_prepare_v2(g_db, "SELECT gps_checked FROM photos WHERE path = ?1;", -1, &stmt, nullptr) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, filePath.c_str(), static_cast<int>(filePath.size()), SQLITE_TRANSIENT);
    if (sqlite3_step(stmt) == SQLITE_ROW) {
      checked = sqlite3_column_int(stmt, 0) != 0;
    }
    sqlite3_finalize(stmt);
  }
  return checked;
}

void SavePhotoLocationInDb(const std::string& filePath, const std::string& locationName) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db || filePath.empty() || locationName.empty()) return;
  sqlite3_stmt* stmt = nullptr;
  const char* sql = "UPDATE photos SET location_name = ?2 WHERE path = ?1;";
  if (sqlite3_prepare_v2(g_db, sql, -1, &stmt, nullptr) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, filePath.c_str(), static_cast<int>(filePath.size()), SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, locationName.c_str(), static_cast<int>(locationName.size()), SQLITE_TRANSIENT);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
  }
}

void SavePhotoEditsInDb(const std::string& filePath, const std::string& editsJson) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db || filePath.empty()) return;

  sqlite3_stmt* stmt = nullptr;
  const char* sql =
      "INSERT INTO photos(path, edits_json) VALUES(?1, ?2) "
      "ON CONFLICT(path) DO UPDATE SET edits_json = excluded.edits_json;";

  if (sqlite3_prepare_v2(g_db, sql, -1, &stmt, nullptr) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, filePath.c_str(), static_cast<int>(filePath.size()), SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, editsJson.c_str(), static_cast<int>(editsJson.size()), SQLITE_TRANSIENT);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
  }
}

void SavePhotoEditsBatchInDb(const std::vector<std::string>& filePaths,
                             const std::string& editsJson) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db || filePaths.empty()) return;

  sqlite3_exec(g_db, "BEGIN IMMEDIATE;", nullptr, nullptr, nullptr);
  sqlite3_stmt* stmt = nullptr;
  const char* sql =
      "INSERT INTO photos(path, edits_json) VALUES(?1, ?2) "
      "ON CONFLICT(path) DO UPDATE SET edits_json = excluded.edits_json;";
  if (sqlite3_prepare_v2(g_db, sql, -1, &stmt, nullptr) == SQLITE_OK) {
    for (const auto& fp : filePaths) {
      if (fp.empty()) continue;
      sqlite3_reset(stmt);
      sqlite3_clear_bindings(stmt);
      sqlite3_bind_text(stmt, 1, fp.c_str(), static_cast<int>(fp.size()), SQLITE_TRANSIENT);
      sqlite3_bind_text(stmt, 2, editsJson.c_str(), static_cast<int>(editsJson.size()), SQLITE_TRANSIENT);
      sqlite3_step(stmt);
    }
    sqlite3_finalize(stmt);
  }
  sqlite3_exec(g_db, "COMMIT;", nullptr, nullptr, nullptr);
}

void SetPhotosTrashedInDb(const std::vector<std::string>& filePaths, int trashedState) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db || filePaths.empty()) return;

  sqlite3_exec(g_db, "BEGIN IMMEDIATE;", nullptr, nullptr, nullptr);
  sqlite3_stmt* stmt = nullptr;
  const char* sql =
      "INSERT INTO photos(path, trashed) VALUES(?1, ?2) "
      "ON CONFLICT(path) DO UPDATE SET trashed = excluded.trashed;";
  if (sqlite3_prepare_v2(g_db, sql, -1, &stmt, nullptr) == SQLITE_OK) {
    for (const auto& fp : filePaths) {
      if (fp.empty()) continue;
      sqlite3_reset(stmt);
      sqlite3_clear_bindings(stmt);
      sqlite3_bind_text(stmt, 1, fp.c_str(), static_cast<int>(fp.size()), SQLITE_TRANSIENT);
      sqlite3_bind_int(stmt, 2, trashedState);
      sqlite3_step(stmt);
    }
    sqlite3_finalize(stmt);
  }
  sqlite3_exec(g_db, "COMMIT;", nullptr, nullptr, nullptr);
}

std::vector<std::string> QueryDismissedPathsInDb(const std::string& rootFolder) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  std::vector<std::string> out;
  if (!g_db || rootFolder.empty()) return out;
  const std::string normRoot = NormalizeKey(rootFolder);
  sqlite3_stmt* stmt = nullptr;
  if (sqlite3_prepare_v2(
          g_db,
          "SELECT path FROM photos WHERE root_folder = ?1 AND trashed = 2;",
          -1, &stmt, nullptr) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, normRoot.c_str(), static_cast<int>(normRoot.size()), SQLITE_TRANSIENT);
    while (sqlite3_step(stmt) == SQLITE_ROW) {
      const char* p = reinterpret_cast<const char*>(sqlite3_column_text(stmt, 0));
      if (p && p[0] != '\0') out.emplace_back(p);
    }
    sqlite3_finalize(stmt);
  }
  return out;
}

void SavePhotoEmbeddingInDb(const std::string& filePath, const std::string& embeddingB64) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db || filePath.empty() || embeddingB64.empty()) return;
  sqlite3_stmt* stmt = nullptr;
  const char* sql =
      "INSERT INTO photos(path, ai_embedding) VALUES(?1, ?2) "
      "ON CONFLICT(path) DO UPDATE SET ai_embedding = excluded.ai_embedding;";
  if (sqlite3_prepare_v2(g_db, sql, -1, &stmt, nullptr) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, filePath.c_str(), static_cast<int>(filePath.size()), SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, embeddingB64.c_str(), static_cast<int>(embeddingB64.size()), SQLITE_TRANSIENT);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
  }
}

std::string QueryAllPhotoEmbeddingsRawJson() {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db) return "[]";
  sqlite3_stmt* stmt = nullptr;
  const char* sql = "SELECT path, ai_embedding FROM photos WHERE length(ai_embedding) > 16;";
  if (sqlite3_prepare_v2(g_db, sql, -1, &stmt, nullptr) != SQLITE_OK) return "[]";

  std::string out;
  out.reserve(128 * 1024);
  out.push_back('[');
  bool first = true;
  while (sqlite3_step(stmt) == SQLITE_ROW) {
    const char* path = reinterpret_cast<const char*>(sqlite3_column_text(stmt, 0));
    const char* vec = reinterpret_cast<const char*>(sqlite3_column_text(stmt, 1));
    if (!path || !vec || vec[0] == '\0') continue;
    if (!first) out.push_back(',');
    first = false;
    out += "{\"path\":";
    AppendJsonEscaped(out, path);
    out += ",\"vec\":";
    AppendJsonEscaped(out, vec);
    out.push_back('}');
  }
  sqlite3_finalize(stmt);
  out.push_back(']');
  return out;
}

void ClearAllPhotoEmbeddingsInDb() {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db) return;
  sqlite3_exec(g_db, "UPDATE photos SET ai_embedding = '';", nullptr, nullptr, nullptr);
}

void DeleteRootFolderInDb(const std::string& rootFolder) {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db || rootFolder.empty()) return;
  const std::string normRoot = NormalizeKey(rootFolder);
  sqlite3_stmt* stmt = nullptr;
  if (sqlite3_prepare_v2(g_db, "DELETE FROM photos WHERE root_folder = ?1;", -1, &stmt, nullptr) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, normRoot.c_str(), static_cast<int>(normRoot.size()), SQLITE_TRANSIENT);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
  }
}

void ResetCatalogDbInDb() {
  std::lock_guard<std::mutex> lock(g_dbMutex);
  if (!g_db) return;
  sqlite3_exec(g_db, "DELETE FROM photos;", nullptr, nullptr, nullptr);
  sqlite3_exec(g_db, "VACUUM;", nullptr, nullptr, nullptr);
}

} // namespace pelagic
