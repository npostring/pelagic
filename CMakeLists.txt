cmake_minimum_required(VERSION 3.20)
project(Pelagic VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT WIN32)
  message(FATAL_ERROR "Pelagic native shell targets Windows (Win32 + WebView2).")
endif()

include(FetchContent)

# 1. Microsoft.Web.WebView2 NuGet package (headers + static loader lib)
FetchContent_Declare(
  webview2
  URL "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.2903.40"
  DOWNLOAD_NAME "Microsoft.Web.WebView2.1.0.2903.40.zip"
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(webview2)

set(WEBVIEW2_INCLUDE_DIR "${webview2_SOURCE_DIR}/build/native/include")
set(WEBVIEW2_STATIC_LIB "${webview2_SOURCE_DIR}/build/native/x64/WebView2LoaderStatic.lib")

# 2. nlohmann/json single header
set(JSON_HEADER_DIR "${CMAKE_BINARY_DIR}/deps/nlohmann")
set(JSON_HEADER_PATH "${JSON_HEADER_DIR}/json.hpp")
if(NOT EXISTS "${JSON_HEADER_PATH}")
  file(MAKE_DIRECTORY "${JSON_HEADER_DIR}")
  file(DOWNLOAD
    "https://github.com/nlohmann/json/releases/download/v3.11.3/json.hpp"
    "${JSON_HEADER_PATH}"
    SHOW_PROGRESS
    STATUS JSON_DL_STATUS
  )
  list(GET JSON_DL_STATUS 0 JSON_DL_CODE)
  if(NOT JSON_DL_CODE EQUAL 0)
    message(FATAL_ERROR "Failed to download nlohmann/json.hpp: ${JSON_DL_STATUS}")
  endif()
endif()

# 3. SQLite3 amalgamation (static single-file catalog DB, zero external DLLs!)
FetchContent_Declare(
  sqlite3_amalg
  URL "https://www.sqlite.org/2025/sqlite-amalgamation-3490100.zip"
  DOWNLOAD_NAME "sqlite-amalgamation-3490100.zip"
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(sqlite3_amalg)

add_library(sqlite3_static STATIC
  "${sqlite3_amalg_SOURCE_DIR}/sqlite3.c"
)
target_include_directories(sqlite3_static PUBLIC "${sqlite3_amalg_SOURCE_DIR}")
target_compile_definitions(sqlite3_static PRIVATE
  SQLITE_THREADSAFE=1
  SQLITE_ENABLE_FTS5
  SQLITE_OMIT_LOAD_EXTENSION
)
if(MSVC)
  target_compile_options(sqlite3_static PRIVATE /O2 /w)
  set_property(TARGET sqlite3_static PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()

# 4. LibRaw 0.22.3 (static single-file native X-Trans / RAW demosaic engine, zero external DLLs!)
FetchContent_Declare(
  libraw_src
  URL "https://github.com/LibRaw/LibRaw/archive/refs/tags/0.22.3.zip"
  DOWNLOAD_NAME "LibRaw-0.22.3.zip"
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(libraw_src)

file(GLOB_RECURSE LIBRAW_SOURCES CONFIGURE_DEPENDS "${libraw_src_SOURCE_DIR}/src/*.cpp")
list(FILTER LIBRAW_SOURCES EXCLUDE REGEX "_ph\\.cpp$")
add_library(libraw_static STATIC ${LIBRAW_SOURCES})
target_include_directories(libraw_static PUBLIC "${libraw_src_SOURCE_DIR}")
target_compile_definitions(libraw_static
  PUBLIC
    LIBRAW_NODLL
  PRIVATE
    WIN32
    _CRT_SECURE_NO_WARNINGS
    _CRT_NONSTDC_NO_DEPRECATE
)
if(MSVC)
  target_compile_options(libraw_static PRIVATE /O2 /w /EHsc /bigobj)
  set_property(TARGET libraw_static PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()

# 5. miniz 3.0.2 (tiny single-file zlib inflate for compressed embedded UI assets)
FetchContent_Declare(
  miniz_src
  URL "https://github.com/richgel999/miniz/releases/download/3.0.2/miniz-3.0.2.zip"
  DOWNLOAD_NAME "miniz-3.0.2.zip"
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(miniz_src)

add_library(miniz_static STATIC
  "${miniz_src_SOURCE_DIR}/miniz.c"
)
target_include_directories(miniz_static PUBLIC "${miniz_src_SOURCE_DIR}")
target_compile_definitions(miniz_static PRIVATE
  MINIZ_NO_STDIO
  MINIZ_NO_TIME
  MINIZ_NO_ARCHIVE_APIS
  MINIZ_NO_ZLIB_COMPATIBLE_NAMES
)
if(MSVC)
  target_compile_options(miniz_static PRIVATE /O2 /w)
  set_property(TARGET miniz_static PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()

add_executable(Pelagic WIN32
  native/main.cpp
  native/bridge.cpp
  native/bridge.hpp
  native/catalog_db.cpp
  native/catalog_db.hpp
  native/pelagic.rc
  native/pelagic.manifest
)

target_include_directories(Pelagic PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}/native"
  "${WEBVIEW2_INCLUDE_DIR}"
  "${CMAKE_BINARY_DIR}/deps"
)

target_compile_definitions(Pelagic PRIVATE
  UNICODE
  _UNICODE
  NOMINMAX
  WIN32_LEAN_AND_MEAN
  _WIN32_WINNT=0x0A00
  PELAGIC_HAS_LIBRAW=1
  LIBRAW_NODLL
)

if(MSVC)
  target_compile_options(Pelagic PRIVATE /W4 /utf-8 /EHsc /O2)
  # Use static CRT (/MT) so WebView2LoaderStatic.lib links cleanly without VCRUNTIME redist dependency
  set_property(TARGET Pelagic PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()

target_link_libraries(Pelagic PRIVATE
  "${WEBVIEW2_STATIC_LIB}"
  sqlite3_static
  libraw_static
  miniz_static
  ws2_32
  user32
  gdi32
  dwmapi
  ole32
  oleaut32
  shell32
  shlwapi
  comdlg32
  windowscodecs
  crypt32
  advapi32
  version
)

# Web UI is embedded directly into Pelagic.exe via Win32 RCDATA (single-file executable!)
