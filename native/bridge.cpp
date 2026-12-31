#ifdef PELAGIC_HAS_LIBRAW
#include <winsock2.h>
#include <libraw/libraw.h>
#endif

#include "bridge.hpp"

#include <shlobj.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <wincodec.h>
#include <wincrypt.h>
#include <wrl/client.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <mutex>
#include <thread>
#include <unordered_map>
#include <unordered_set>

using Microsoft::WRL::ComPtr;
using json = nlohmann::json;

namespace pelagic {

#ifdef PELAGIC_HAS_LIBRAW
bool DemosaicRawToJpegLibRaw(const std::wstring& wPath,
                             std::vector<uint8_t>& outJpeg,
                             bool fullRes);
#endif

namespace {

std::wstring ToLowerW(std::wstring s) {
  std::transform(s.begin(), s.end(), s.begin(), [](wchar_t c) {
    return (c >= L'A' && c <= L'Z') ? static_cast<wchar_t>(c - L'A' + L'a') : c;
  });
  return s;
}

std::wstring GetExtLowerW(const std::wstring& path) {
  auto dot = path.find_last_of(L'.');
  if (dot == std::wstring::npos) return L"";
  auto slash = path.find_last_of(L"\\/");
  if (slash != std::wstring::npos && dot < slash) return L"";
  return ToLowerW(path.substr(dot));
}

std::wstring GetBaseNameW(const std::wstring& path) {
  auto slash = path.find_last_of(L"\\/");
  if (slash == std::wstring::npos) return path;
  return path.substr(slash + 1);
}

bool IsRawExt(const std::wstring& extLower) {
  return extLower == L".raf" || extLower == L".arw" || extLower == L".cr2" ||
         extLower == L".cr3" || extLower == L".nef" || extLower == L".nrw" ||
         extLower == L".orf" || extLower == L".rw2" || extLower == L".dng" ||
         extLower == L".pef" || extLower == L".srw";
}

bool IsSupportedExt(const std::wstring& extLower) {
  return IsRawExt(extLower) || extLower == L".jpg" || extLower == L".jpeg" ||
         extLower == L".png" || extLower == L".webp";
}

bool IsSkippedDir(const std::wstring& nameLower) {
  if (nameLower.empty() || nameLower[0] == L'.') return true;
  static const std::unordered_set<std::wstring> kSkip = {
      L"@eadir",
      L"#recycle",
      L"$recycle.bin",
      L"system volume information",
      L".trashes",
      L".spotlight-v100",
      L"__macosx",
  };
  return kSkip.count(nameLower) > 0;
}

uint32_t ReadBE32(const uint8_t* p) {
  return (static_cast<uint32_t>(p[0]) << 24) |
         (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) |
         static_cast<uint32_t>(p[3]);
}

bool ReadWholeFile(const std::wstring& path, std::vector<uint8_t>& out) {
  HANDLE h = CreateFileW(path.c_str(), GENERIC_READ,
                         FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                         nullptr, OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
  if (h == INVALID_HANDLE_VALUE) return false;

  LARGE_INTEGER li{};
  if (!GetFileSizeEx(h, &li) || li.QuadPart <= 0 || li.QuadPart > 256LL * 1024 * 1024) {
    CloseHandle(h);
    return false;
  }

  out.resize(static_cast<size_t>(li.QuadPart));
  size_t totalRead = 0;
  while (totalRead < out.size()) {
    DWORD chunk = static_cast<DWORD>(std::min<size_t>(out.size() - totalRead, 16 * 1024 * 1024));
    DWORD got = 0;
    if (!ReadFile(h, out.data() + totalRead, chunk, &got, nullptr) || got == 0) {
      break;
    }
    totalRead += got;
  }
  CloseHandle(h);
  out.resize(totalRead);
  return totalRead > 0;
}

struct PhotoBuffer {
  std::vector<uint8_t> bytes;
  std::string mime = "image/jpeg";
  std::string rawEngine = "standard";
};

// Reads embedded JPEG slice from FUJIFILM .RAF without transferring 80MB raw sensor over NAS
bool ReadPhotoJpegOrBuffer(const std::wstring& path, PhotoBuffer& out) {
  const std::wstring ext = GetExtLowerW(path);
  if (ext == L".raf") {
    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ,
                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE) {
      LARGE_INTEGER fileSize{};
      uint8_t hdr[160]{};
      DWORD readHdr = 0;
      if (GetFileSizeEx(h, &fileSize) &&
          ReadFile(h, hdr, sizeof(hdr), &readHdr, nullptr) &&
          readHdr >= 92 &&
          std::memcmp(hdr, "FUJIFILMCCD-RAW", 15) == 0) {
        uint32_t jpegOffset = ReadBE32(hdr + 84);
        uint32_t jpegLength = ReadBE32(hdr + 88);
        if (jpegOffset > 0 && jpegLength > 1024 &&
            static_cast<int64_t>(jpegOffset) + static_cast<int64_t>(jpegLength) <= fileSize.QuadPart &&
            jpegLength <= 30u * 1024u * 1024u) {
          LARGE_INTEGER seekPos{};
          seekPos.QuadPart = jpegOffset;
          if (SetFilePointerEx(h, seekPos, nullptr, FILE_BEGIN)) {
            out.bytes.resize(jpegLength);
            size_t gotTotal = 0;
            while (gotTotal < jpegLength) {
              DWORD chunk = static_cast<DWORD>(std::min<size_t>(jpegLength - gotTotal, 8 * 1024 * 1024));
              DWORD got = 0;
              if (!ReadFile(h, out.bytes.data() + gotTotal, chunk, &got, nullptr) || got == 0) break;
              gotTotal += got;
            }
            CloseHandle(h);
            if (gotTotal == jpegLength) {
              out.mime = "image/jpeg";
              out.rawEngine = "raf-embedded";
              return true;
            }
          }
        }
      }
      CloseHandle(h);
    }
    // Fallback
    if (!ReadWholeFile(path, out.bytes)) return false;
    out.mime = "image/jpeg";
    out.rawEngine = "raf-embedded";
    return true;
  }

#ifdef PELAGIC_HAS_LIBRAW
  if (IsRawExt(ext)) {
    auto raw = std::make_unique<LibRaw>();
    if (raw->open_file(path.c_str()) == LIBRAW_SUCCESS) {
      if (raw->unpack_thumb() == LIBRAW_SUCCESS) {
        int errc = 0;
        libraw_processed_image_t* thumb = raw->dcraw_make_mem_thumb(&errc);
        if (thumb) {
          // Skip tiny embedded thumbnails (e.g. 160x120 in some NEF/ARW files) and demosaic instead
          const unsigned longEdge = std::max<unsigned>(raw->imgdata.thumbnail.twidth,
                                                       raw->imgdata.thumbnail.theight);
          if (thumb->type == LIBRAW_IMAGE_JPEG && thumb->data_size > 256 &&
              (longEdge == 0 || longEdge >= 640)) {
            out.bytes.assign(thumb->data, thumb->data + thumb->data_size);
            out.mime = "image/jpeg";
            out.rawEngine = "rawpy-16bit";
            LibRaw::dcraw_clear_mem(thumb);
            return true;
          }
          LibRaw::dcraw_clear_mem(thumb);
        }
      }
    }
    if (DemosaicRawToJpegLibRaw(path, out.bytes, false)) {
      out.mime = "image/jpeg";
      out.rawEngine = "rawpy-16bit";
      return true;
    }
    return false;
  }
#endif

  if (!ReadWholeFile(path, out.bytes)) return false;
  if (ext == L".png") out.mime = "image/png";
  else if (ext == L".webp") out.mime = "image/webp";
  else out.mime = "image/jpeg";
  out.rawEngine = "standard";
  return true;
}

// Fast native 420px JPEG thumbnail generation using Windows Imaging Component (WIC)
bool ResizeToJpegThumbWic(const std::vector<uint8_t>& inputBytes,
                          uint32_t maxSide,
                          std::vector<uint8_t>& outJpeg,
                          uint32_t& outOrigW,
                          uint32_t& outOrigH) {
  if (inputBytes.empty()) return false;

  thread_local ComPtr<IWICImagingFactory> tlFactory;
  if (!tlFactory) {
    HRESULT fhr = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
                                   IID_PPV_ARGS(&tlFactory));
    if (FAILED(fhr) || !tlFactory) return false;
  }
  IWICImagingFactory* factory = tlFactory.Get();
  HRESULT hr = S_OK;

  ComPtr<IWICStream> inStream;
  hr = factory->CreateStream(&inStream);
  if (FAILED(hr)) return false;

  hr = inStream->InitializeFromMemory(
      const_cast<BYTE*>(inputBytes.data()),
      static_cast<DWORD>(inputBytes.size()));
  if (FAILED(hr)) return false;

  ComPtr<IWICBitmapDecoder> decoder;
  hr = factory->CreateDecoderFromStream(inStream.Get(), nullptr,
                                        WICDecodeMetadataCacheOnDemand, &decoder);
  if (FAILED(hr)) return false;

  ComPtr<IWICBitmapFrameDecode> frame;
  hr = decoder->GetFrame(0, &frame);
  if (FAILED(hr)) return false;

  UINT w = 0, h = 0;
  hr = frame->GetSize(&w, &h);
  if (FAILED(hr) || w == 0 || h == 0) return false;

  UINT origW = w;
  UINT origH = h;
  ComPtr<IWICBitmapSource> source = frame;

  // Fast JPEG DCT downscale decode (e.g. 7728x5152 -> 966x644 directly in decoder, ~10-20x faster!)
  if (std::max(w, h) > maxSide * 2) {
    ComPtr<IWICBitmapSourceTransform> transform;
    if (SUCCEEDED(frame.As(&transform)) && transform) {
      UINT reqW = w >= h ? maxSide : std::max<UINT>(1, static_cast<UINT>((static_cast<uint64_t>(w) * maxSide) / h));
      UINT reqH = h > w ? maxSide : std::max<UINT>(1, static_cast<UINT>((static_cast<uint64_t>(h) * maxSide) / w));
      if (SUCCEEDED(transform->GetClosestSize(&reqW, &reqH)) &&
          reqW > 0 && reqH > 0 && (reqW < w || reqH < h)) {
        GUID fmt = GUID_WICPixelFormat24bppBGR;
        const UINT stride = (reqW * 3u + 3u) & ~3u;
        const size_t bufSize = static_cast<size_t>(stride) * reqH;
        std::vector<BYTE> pixels(bufSize);
        if (SUCCEEDED(transform->CopyPixels(
                nullptr, reqW, reqH, &fmt, WICBitmapTransformRotate0,
                stride, static_cast<UINT>(bufSize), pixels.data()))) {
          ComPtr<IWICBitmap> fastBmp;
          if (SUCCEEDED(factory->CreateBitmapFromMemory(
                  reqW, reqH, GUID_WICPixelFormat24bppBGR,
                  stride, static_cast<UINT>(bufSize), pixels.data(), &fastBmp)) && fastBmp) {
            source = fastBmp;
            w = reqW;
            h = reqH;
          }
        }
      }
    }
  }

  // Apply EXIF Orientation (1..8) so portrait & upside-down photos render right-side-up!
  ComPtr<IWICMetadataQueryReader> metaReader;
  if (SUCCEEDED(frame->GetMetadataQueryReader(&metaReader)) && metaReader) {
    PROPVARIANT propVar;
    PropVariantInit(&propVar);
    HRESULT mhr = metaReader->GetMetadataByName(L"/app1/ifd/{ushort=274}", &propVar);
    if (FAILED(mhr)) {
      mhr = metaReader->GetMetadataByName(L"/ifd/{ushort=274}", &propVar);
    }
    if (SUCCEEDED(mhr) && propVar.vt == VT_UI2) {
      WICBitmapTransformOptions opt = WICBitmapTransformRotate0;
      bool swapDims = false;
      switch (propVar.uiVal) {
        case 2: opt = WICBitmapTransformFlipHorizontal; break;
        case 3: opt = WICBitmapTransformRotate180; break;
        case 4: opt = WICBitmapTransformFlipVertical; break;
        case 5: opt = static_cast<WICBitmapTransformOptions>(WICBitmapTransformRotate90 | WICBitmapTransformFlipHorizontal); swapDims = true; break;
        case 6: opt = WICBitmapTransformRotate90; swapDims = true; break;
        case 7: opt = static_cast<WICBitmapTransformOptions>(WICBitmapTransformRotate270 | WICBitmapTransformFlipHorizontal); swapDims = true; break;
        case 8: opt = WICBitmapTransformRotate270; swapDims = true; break;
        default: break;
      }
      if (opt != WICBitmapTransformRotate0) {
        ComPtr<IWICBitmapFlipRotator> rotator;
        if (SUCCEEDED(factory->CreateBitmapFlipRotator(&rotator)) &&
            SUCCEEDED(rotator->Initialize(source.Get(), opt))) {
          source = rotator;
          if (swapDims) {
            std::swap(w, h);
            std::swap(origW, origH);
          }
        }
      }
    }
    PropVariantClear(&propVar);
  }

  outOrigW = origW;
  outOrigH = origH;

  UINT targetW = w;
  UINT targetH = h;
  if (std::max(w, h) > maxSide) {
    if (w >= h) {
      targetW = maxSide;
      targetH = std::max<UINT>(1, static_cast<UINT>((static_cast<uint64_t>(h) * maxSide) / w));
    } else {
      targetH = maxSide;
      targetW = std::max<UINT>(1, static_cast<UINT>((static_cast<uint64_t>(w) * maxSide) / h));
    }
    ComPtr<IWICBitmapScaler> scaler;
    hr = factory->CreateBitmapScaler(&scaler);
    if (SUCCEEDED(hr)) {
      // Linear interpolation is 3-4x faster than Fant on 24MP+ RAWs with identical 420px visual quality
      hr = scaler->Initialize(source.Get(), targetW, targetH, WICBitmapInterpolationModeLinear);
      if (SUCCEEDED(hr)) {
        source = scaler;
      }
    }
  }

  ComPtr<IWICFormatConverter> converter;
  hr = factory->CreateFormatConverter(&converter);
  if (FAILED(hr)) return false;
  hr = converter->Initialize(source.Get(), GUID_WICPixelFormat24bppBGR,
                             WICBitmapDitherTypeNone, nullptr, 0.0,
                             WICBitmapPaletteTypeCustom);
  if (FAILED(hr)) return false;

  ComPtr<IStream> memStream;
  hr = CreateStreamOnHGlobal(nullptr, TRUE, &memStream);
  if (FAILED(hr)) return false;

  ComPtr<IWICBitmapEncoder> encoder;
  hr = factory->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, &encoder);
  if (FAILED(hr)) return false;
  hr = encoder->Initialize(memStream.Get(), WICBitmapEncoderNoCache);
  if (FAILED(hr)) return false;

  ComPtr<IWICBitmapFrameEncode> encFrame;
  ComPtr<IPropertyBag2> props;
  hr = encoder->CreateNewFrame(&encFrame, &props);
  if (FAILED(hr)) return false;

  if (props) {
    PROPBAG2 option{};
    option.pstrName = const_cast<LPOLESTR>(L"ImageQuality");
    VARIANT varValue;
    VariantInit(&varValue);
    varValue.vt = VT_R4;
    varValue.fltVal = 0.78f;
    props->Write(1, &option, &varValue);
  }

  hr = encFrame->Initialize(props.Get());
  if (FAILED(hr)) return false;
  hr = encFrame->SetSize(targetW, targetH);
  if (FAILED(hr)) return false;
  WICPixelFormatGUID pixFmt = GUID_WICPixelFormat24bppBGR;
  hr = encFrame->SetPixelFormat(&pixFmt);
  if (FAILED(hr)) return false;
  hr = encFrame->WriteSource(converter.Get(), nullptr);
  if (FAILED(hr)) return false;
  hr = encFrame->Commit();
  if (FAILED(hr)) return false;
  hr = encoder->Commit();
  if (FAILED(hr)) return false;

  STATSTG stat{};
  if (FAILED(memStream->Stat(&stat, STATFLAG_NONAME)) || stat.cbSize.QuadPart == 0) {
    return false;
  }

  LARGE_INTEGER zero{};
  memStream->Seek(zero, STREAM_SEEK_SET, nullptr);
  outJpeg.resize(static_cast<size_t>(stat.cbSize.QuadPart));
  ULONG bytesRead = 0;
  hr = memStream->Read(outJpeg.data(), static_cast<ULONG>(outJpeg.size()), &bytesRead);
  if (FAILED(hr) || bytesRead == 0) return false;
  outJpeg.resize(bytesRead);
  return true;
}

int64_t FileTimeToUnixMs(const FILETIME& ft) {
  ULARGE_INTEGER uli{};
  uli.LowPart = ft.dwLowDateTime;
  uli.HighPart = ft.dwHighDateTime;
  // Windows FILETIME epoch (1601-01-01) to Unix epoch (1970-01-01) in 100ns ticks
  constexpr uint64_t kEpochDiff = 116444736000000000ULL;
  if (uli.QuadPart <= kEpochDiff) return 0;
  return static_cast<int64_t>((uli.QuadPart - kEpochDiff) / 10000ULL);
}

uint64_t HashFnv1a64(const std::wstring& s) {
  uint64_t h = 14695981039346656037ULL;
  for (wchar_t c : s) {
    h ^= static_cast<uint64_t>(c & 0xFF);
    h *= 1099511628211ULL;
    h ^= static_cast<uint64_t>((c >> 8) & 0xFF);
    h *= 1099511628211ULL;
  }
  return h;
}

std::wstring GetThumbCacheRoot() {
  static std::wstring cached = []() -> std::wstring {
    PWSTR localAppData = nullptr;
    std::wstring root;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &localAppData)) &&
        localAppData) {
      root = std::wstring(localAppData) + L"\\Pelagic\\thumb-cache";
      CoTaskMemFree(localAppData);
      SHCreateDirectoryExW(nullptr, root.c_str(), nullptr);
    }
    return root;
  }();
  return cached;
}

bool GetThumbCacheJpgPath(const std::wstring& wPath,
                          std::wstring& outJpgPath,
                          bool createShardDir) {
  const std::wstring cacheRoot = GetThumbCacheRoot();
  if (cacheRoot.empty()) return false;
  uint64_t h = HashFnv1a64(ToLowerW(wPath));
  wchar_t hexBuf[24]{};
  swprintf_s(hexBuf, L"%016llx", static_cast<unsigned long long>(h));
  std::wstring shardDir = cacheRoot + L"\\" + std::wstring(hexBuf, 2);
  if (createShardDir) {
    CreateDirectoryW(shardDir.c_str(), nullptr);
  }
  outJpgPath = shardDir + L"\\" + hexBuf + L"_v2.jpg";
  return true;
}

bool WriteWholeFileAtomic(const std::wstring& path, const uint8_t* data, size_t size) {
  std::wstring tmpPath = path + L"." + std::to_wstring(GetCurrentThreadId()) + L".tmp";
  HANDLE h = CreateFileW(tmpPath.c_str(), GENERIC_WRITE, 0, nullptr,
                         CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (h == INVALID_HANDLE_VALUE) return false;
  DWORD written = 0;
  BOOL ok = WriteFile(h, data, static_cast<DWORD>(size), &written, nullptr);
  CloseHandle(h);
  if (!ok || written != size) {
    DeleteFileW(tmpPath.c_str());
    return false;
  }
  if (!MoveFileExW(tmpPath.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING)) {
    DeleteFileW(tmpPath.c_str());
    return false;
  }
  return true;
}

bool WriteWholeFile(const std::wstring& path, const uint8_t* data, size_t size) {
  return WriteWholeFileAtomic(path, data, size);
}

struct ScannedFile {
  std::string path;
  int64_t mtimeMs;
};

std::atomic<uint64_t> g_scanGeneration{0};

void ScanFolderRecursiveW(const std::wstring& dir,
                          int depth,
                          int maxDepth,
                          size_t maxFiles,
                          uint64_t scanGen,
                          std::vector<ScannedFile>& acc) {
  if (depth > maxDepth || acc.size() >= maxFiles ||
      g_scanGeneration.load(std::memory_order_relaxed) != scanGen) {
    return;
  }

  std::wstring pattern = dir;
  if (!pattern.empty() && pattern.back() != L'\\' && pattern.back() != L'/') {
    pattern += L'\\';
  }
  const std::wstring baseDir = pattern;
  pattern += L'*';

  WIN32_FIND_DATAW fd{};
  HANDLE hFind = FindFirstFileExW(pattern.c_str(), FindExInfoBasic, &fd,
                                  FindExSearchNameMatch, nullptr, FIND_FIRST_EX_LARGE_FETCH);
  if (hFind == INVALID_HANDLE_VALUE) return;

  std::vector<std::wstring> subDirs;
  do {
    if (acc.size() >= maxFiles ||
        g_scanGeneration.load(std::memory_order_relaxed) != scanGen) {
      break;
    }
    std::wstring name(fd.cFileName);
    if (name == L"." || name == L"..") continue;
    std::wstring lower = ToLowerW(name);
    if (IsSkippedDir(lower)) continue;

    std::wstring fullPath = baseDir + name;
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
      if (depth < maxDepth) {
        subDirs.push_back(std::move(fullPath));
      }
    } else {
      if (IsSupportedExt(GetExtLowerW(name))) {
        acc.push_back({WideToUtf8(fullPath), FileTimeToUnixMs(fd.ftLastWriteTime)});
      }
    }
  } while (FindNextFileW(hFind, &fd));

  FindClose(hFind);

  for (const auto& sub : subDirs) {
    if (acc.size() >= maxFiles ||
        g_scanGeneration.load(std::memory_order_relaxed) != scanGen) {
      break;
    }
    ScanFolderRecursiveW(sub, depth + 1, maxDepth, maxFiles, scanGen, acc);
  }
}

} // namespace

std::string UrlDecode(const std::string& encoded) {
  std::string out;
  out.reserve(encoded.size());
  for (size_t i = 0; i < encoded.size(); ++i) {
    if (encoded[i] == '%' && i + 2 < encoded.size()) {
      auto hexVal = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
      };
      int hi = hexVal(encoded[i + 1]);
      int lo = hexVal(encoded[i + 2]);
      if (hi >= 0 && lo >= 0) {
        out.push_back(static_cast<char>((hi << 4) | lo));
        i += 2;
        continue;
      }
    } else if (encoded[i] == '+') {
      out.push_back(' ');
      continue;
    }
    out.push_back(encoded[i]);
  }
  return out;
}

std::wstring Utf8ToWide(const std::string& utf8) {
  if (utf8.empty()) return L"";
  int len = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
  if (len <= 0) return L"";
  std::wstring out(static_cast<size_t>(len), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), len);
  return out;
}

std::string WideToUtf8(const std::wstring& wide) {
  if (wide.empty()) return "";
  int len = WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()),
                                nullptr, 0, nullptr, nullptr);
  if (len <= 0) return "";
  std::string out(static_cast<size_t>(len), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()),
                      out.data(), len, nullptr, nullptr);
  return out;
}

std::string Base64Encode(const uint8_t* data, size_t size) {
  if (!data || size == 0) return "";
  DWORD outLen = 0;
  if (!CryptBinaryToStringA(data, static_cast<DWORD>(size),
                            CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF,
                            nullptr, &outLen) || outLen == 0) {
    return "";
  }
  std::string out(outLen, '\0');
  if (!CryptBinaryToStringA(data, static_cast<DWORD>(size),
                            CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF,
                            out.data(), &outLen)) {
    return "";
  }
  if (!out.empty() && out.back() == '\0') out.pop_back();
  return out;
}

bool Base64Decode(const std::string& b64, std::vector<uint8_t>& out) {
  if (b64.empty()) return false;
  DWORD outLen = 0;
  if (!CryptStringToBinaryA(b64.data(), static_cast<DWORD>(b64.size()),
                            CRYPT_STRING_BASE64, nullptr, &outLen, nullptr, nullptr)) {
    return false;
  }
  out.resize(outLen);
  if (!CryptStringToBinaryA(b64.data(), static_cast<DWORD>(b64.size()),
                            CRYPT_STRING_BASE64, out.data(), &outLen, nullptr, nullptr)) {
    return false;
  }
  out.resize(outLen);
  return true;
}

json HandleCheckRawEngine() {
  return json{
      {"available", true},
#ifdef PELAGIC_HAS_LIBRAW
      {"engine", "native-libraw-xtrans"},
#else
      {"engine", "native-wic-raf"},
#endif
  };
}

std::string HandleGetCachedFolderIndexRaw(const std::string& folderPath) {
  if (folderPath.empty()) return "[]";
  return QueryFolderCatalogRawJson(folderPath);
}

void CancelActiveScans() {
  g_scanGeneration.fetch_add(1, std::memory_order_relaxed);
}

std::vector<ScannedFileInfo> ScanFolderParallelStream(
    const std::string& folderPath,
    const std::function<void(const std::vector<ScannedFileInfo>&)>& onBatch,
    bool* outAccessible) {
  if (outAccessible) *outAccessible = false;
  std::vector<ScannedFileInfo> allFiles;
  std::wstring rootW = Utf8ToWide(folderPath);
  if (rootW.empty()) return allFiles;

  // Guard against offline NAS / disconnected drive: never wipe cached DB rows when root is unreachable!
  DWORD rootAttr = GetFileAttributesW(rootW.c_str());
  if (rootAttr == INVALID_FILE_ATTRIBUTES || !(rootAttr & FILE_ATTRIBUTE_DIRECTORY)) {
    return allFiles;
  }

  const uint64_t scanGen = g_scanGeneration.load(std::memory_order_relaxed);
  constexpr int kMaxDepth = 8;
  constexpr size_t kMaxFiles = 50000;
  constexpr size_t kBatchSize = 500;

  const auto dismissedVec = QueryDismissedPathsInDb(folderPath);
  const std::unordered_set<std::string> dismissedSet(dismissedVec.begin(), dismissedVec.end());

  // Step 1: Scan root level first to discover top-level subdirectories for parallel workers
  std::wstring rootBase = rootW;
  if (!rootBase.empty() && rootBase.back() != L'\\' && rootBase.back() != L'/') rootBase += L'\\';
  std::vector<std::wstring> topSubDirs;
  std::vector<ScannedFileInfo> batchBuf;

  WIN32_FIND_DATAW fd{};
  HANDLE hFind = FindFirstFileExW((rootBase + L'*').c_str(), FindExInfoBasic, &fd,
                                  FindExSearchNameMatch, nullptr, FIND_FIRST_EX_LARGE_FETCH);
  if (hFind == INVALID_HANDLE_VALUE) {
    const DWORD err = GetLastError();
    if (err != ERROR_FILE_NOT_FOUND && err != ERROR_NO_MORE_FILES) {
      return allFiles;
    }
  }
  if (outAccessible) *outAccessible = true;
  if (hFind != INVALID_HANDLE_VALUE) {
    do {
      if (allFiles.size() >= kMaxFiles ||
          g_scanGeneration.load(std::memory_order_relaxed) != scanGen) {
        break;
      }
      std::wstring name(fd.cFileName);
      if (name == L"." || name == L"..") continue;
      if (IsSkippedDir(ToLowerW(name))) continue;
      std::wstring full = rootBase + name;
      if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
        topSubDirs.push_back(std::move(full));
      } else if (IsSupportedExt(GetExtLowerW(name))) {
        std::string utf8Full = WideToUtf8(full);
        if (!dismissedSet.empty() && dismissedSet.count(utf8Full) > 0) continue;
        ScannedFileInfo info{std::move(utf8Full), FileTimeToUnixMs(fd.ftLastWriteTime)};
        allFiles.push_back(info);
        batchBuf.push_back(std::move(info));
        if (onBatch && batchBuf.size() >= kBatchSize) {
          onBatch(batchBuf);
          batchBuf.clear();
        }
      }
    } while (FindNextFileW(hFind, &fd));
    FindClose(hFind);
  }

  // Step 2: Parallel worker pool (up to 6 threads) across top-level subdirectories (huge NAS speedup!)
  if (!topSubDirs.empty() && allFiles.size() < kMaxFiles &&
      g_scanGeneration.load(std::memory_order_relaxed) == scanGen) {
    std::atomic<size_t> nextDirIdx{0};
    std::mutex accMutex;
    const size_t numWorkers = std::min<size_t>(6, topSubDirs.size());
    std::vector<std::thread> workers;
    workers.reserve(numWorkers);

    for (size_t w = 0; w < numWorkers; ++w) {
      workers.emplace_back([&]() {
        while (g_scanGeneration.load(std::memory_order_relaxed) == scanGen) {
          size_t idx = nextDirIdx.fetch_add(1);
          if (idx >= topSubDirs.size()) break;
          {
            std::lock_guard<std::mutex> lk(accMutex);
            if (allFiles.size() >= kMaxFiles) break;
          }
          std::vector<ScannedFile> localFiles;
          ScanFolderRecursiveW(topSubDirs[idx], 1, kMaxDepth, kMaxFiles, scanGen, localFiles);
          if (localFiles.empty() ||
              g_scanGeneration.load(std::memory_order_relaxed) != scanGen) {
            continue;
          }

          std::vector<std::vector<ScannedFileInfo>> batchesToEmit;
          {
            std::lock_guard<std::mutex> lk(accMutex);
            for (auto& lf : localFiles) {
              if (allFiles.size() >= kMaxFiles) break;
              if (!dismissedSet.empty() && dismissedSet.count(lf.path) > 0) continue;
              ScannedFileInfo info{std::move(lf.path), lf.mtimeMs};
              allFiles.push_back(info);
              batchBuf.push_back(std::move(info));
              if (onBatch && batchBuf.size() >= kBatchSize) {
                batchesToEmit.push_back(std::move(batchBuf));
                batchBuf.clear();
              }
            }
          }
          if (onBatch && g_scanGeneration.load(std::memory_order_relaxed) == scanGen) {
            for (const auto& b : batchesToEmit) {
              onBatch(b);
            }
          }
        }
      });
    }
    for (auto& t : workers) t.join();
  }

  if (g_scanGeneration.load(std::memory_order_relaxed) != scanGen) {
    return {};
  }

  if (onBatch && !batchBuf.empty()) {
    onBatch(batchBuf);
    batchBuf.clear();
  }

  // Persist to SQLite catalog.db (single fast transaction)
  SyncFolderFilesInDb(folderPath, allFiles, true);
  return allFiles;
}

// Fast zero-allocation EXIF GPS parser from JPEG APP1 header bytes (first ~128KB)
bool ExtractGpsFromJpegBytes(const uint8_t* data, size_t len, double& outLat, double& outLon) {
  if (!data || len < 24 || data[0] != 0xFF || data[1] != 0xD8) return false;
  auto rd16 = [](const uint8_t* p, bool le) -> uint16_t {
    return le ? static_cast<uint16_t>(p[0] | (p[1] << 8))
              : static_cast<uint16_t>((p[0] << 8) | p[1]);
  };
  auto rd32 = [](const uint8_t* p, bool le) -> uint32_t {
    return le ? (static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
                 (static_cast<uint32_t>(p[2]) << 16) | (static_cast<uint32_t>(p[3]) << 24))
              : ((static_cast<uint32_t>(p[0]) << 24) | (static_cast<uint32_t>(p[1]) << 16) |
                 (static_cast<uint32_t>(p[2]) << 8) | static_cast<uint32_t>(p[3]));
  };

  size_t pos = 2;
  while (pos + 4 <= len) {
    if (data[pos] != 0xFF) break;
    while (pos < len && data[pos] == 0xFF) pos++;
    if (pos >= len) break;
    uint8_t marker = data[pos++];
    if (marker == 0xDA || marker == 0xD9) break; // SOS / EOI
    if (pos + 2 > len) break;
    uint16_t segLen = static_cast<uint16_t>((data[pos] << 8) | data[pos + 1]);
    if (segLen < 2 || pos + segLen > len) break;

    if (marker == 0xE1 && segLen >= 16 &&
        std::memcmp(data + pos + 2, "Exif\0\0", 6) == 0) {
      const size_t tiffStart = pos + 8;
      if (tiffStart + 8 > len) return false;
      const bool le = (data[tiffStart] == 'I' && data[tiffStart + 1] == 'I');
      const bool be = (data[tiffStart] == 'M' && data[tiffStart + 1] == 'M');
      if (!le && !be) return false;
      uint32_t ifd0Off = rd32(data + tiffStart + 4, le);
      size_t ifd0 = tiffStart + ifd0Off;
      if (ifd0 + 2 > len) return false;
      uint16_t count = rd16(data + ifd0, le);
      for (uint16_t i = 0; i < count; ++i) {
        size_t e = ifd0 + 2 + static_cast<size_t>(i) * 12;
        if (e + 12 > len) break;
        uint16_t tag = rd16(data + e, le);
        if (tag == 0x8825) {
          uint32_t gpsRel = rd32(data + e + 8, le);
          size_t gpsDir = tiffStart + gpsRel;
          if (gpsDir + 2 > len) return false;
          uint16_t gCount = rd16(data + gpsDir, le);
          char latRef = 'N';
          char lonRef = 'E';
          bool hasLat = false;
          bool hasLon = false;
          double latVal = 0.0;
          double lonVal = 0.0;

          auto readDms = [&](uint32_t relOff, double& dst) -> bool {
            size_t base = tiffStart + relOff;
            if (base + 24 > len) return false;
            uint32_t dn = rd32(data + base, le), dd = rd32(data + base + 4, le);
            uint32_t mn = rd32(data + base + 8, le), md = rd32(data + base + 12, le);
            uint32_t sn = rd32(data + base + 16, le), sd = rd32(data + base + 20, le);
            if (dd == 0) return false;
            double deg = static_cast<double>(dn) / dd;
            double min = (md == 0) ? 0.0 : (static_cast<double>(mn) / md);
            double sec = (sd == 0) ? 0.0 : (static_cast<double>(sn) / sd);
            dst = deg + min / 60.0 + sec / 3600.0;
            return std::isfinite(dst);
          };

          for (uint16_t g = 0; g < gCount; ++g) {
            size_t ge = gpsDir + 2 + static_cast<size_t>(g) * 12;
            if (ge + 12 > len) break;
            uint16_t gTag = rd16(data + ge, le);
            uint16_t gType = rd16(data + ge + 2, le);
            uint32_t gCnt = rd32(data + ge + 4, le);
            if (gTag == 1 && gCnt >= 1) {
              latRef = static_cast<char>(data[ge + 8]);
            } else if (gTag == 2 && (gType == 5 || gType == 10) && gCnt >= 3) {
              hasLat = readDms(rd32(data + ge + 8, le), latVal);
            } else if (gTag == 3 && gCnt >= 1) {
              lonRef = static_cast<char>(data[ge + 8]);
            } else if (gTag == 4 && (gType == 5 || gType == 10) && gCnt >= 3) {
              hasLon = readDms(rd32(data + ge + 8, le), lonVal);
            }
          }

          if (hasLat && hasLon) {
            if (latRef == 'S' || latRef == 's') latVal = -latVal;
            if (lonRef == 'W' || lonRef == 'w') lonVal = -lonVal;
            if (std::fabs(latVal) <= 90.0 && std::fabs(lonVal) <= 180.0 &&
                (latVal != 0.0 || lonVal != 0.0)) {
              outLat = latVal;
              outLon = lonVal;
              return true;
            }
          }
          return false;
        }
      }
      return false;
    }
    pos += segLen;
  }
  return false;
}

// Reads up to maxBytes from the start of a file (TIFF-based RAW headers hold EXIF + MakerNote).
bool ReadFileHead(const std::wstring& wPath, DWORD maxBytes, std::vector<uint8_t>& outBuf) {
  HANDLE h = CreateFileW(wPath.c_str(), GENERIC_READ,
                         FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                         nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (h == INVALID_HANDLE_VALUE) return false;
  outBuf.resize(maxBytes);
  DWORD got = 0;
  const bool ok = ReadFile(h, outBuf.data(), maxBytes, &got, nullptr) && got >= 24;
  CloseHandle(h);
  if (!ok) {
    outBuf.clear();
    return false;
  }
  outBuf.resize(got);
  return true;
}

// Fast 128KB EXIF header slice reader for .jpg/.jpeg and .raf (avoids reading 20-80MB files over NAS!)
bool ReadExifHeaderSlice(const std::wstring& wPath,
                         std::vector<uint8_t>& outBuf,
                         std::string& outRawEngine) {
  const std::wstring ext = GetExtLowerW(wPath);
  if (ext != L".jpg" && ext != L".jpeg" && ext != L".raf") return false;

  HANDLE h = CreateFileW(wPath.c_str(), GENERIC_READ,
                         FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                         nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (h == INVALID_HANDLE_VALUE) return false;

  constexpr DWORD kHeaderSlice = 256u * 1024u;
  if (ext == L".raf") {
    uint8_t hdr[160]{};
    DWORD gotHdr = 0;
    if (!ReadFile(h, hdr, sizeof(hdr), &gotHdr, nullptr) || gotHdr < 92 ||
        std::memcmp(hdr, "FUJIFILMCCD-RAW", 15) != 0) {
      CloseHandle(h);
      return false;
    }
    uint32_t jpegOffset = ReadBE32(hdr + 84);
    uint32_t jpegLength = ReadBE32(hdr + 88);
    if (jpegOffset == 0 || jpegLength < 64) {
      CloseHandle(h);
      return false;
    }
    LARGE_INTEGER seekPos{};
    seekPos.QuadPart = jpegOffset;
    if (!SetFilePointerEx(h, seekPos, nullptr, FILE_BEGIN)) {
      CloseHandle(h);
      return false;
    }
    DWORD toRead = std::min<DWORD>(kHeaderSlice, jpegLength);
    outBuf.resize(toRead);
    DWORD got = 0;
    if (!ReadFile(h, outBuf.data(), toRead, &got, nullptr) || got < 24) {
      CloseHandle(h);
      return false;
    }
    outBuf.resize(got);
#ifdef PELAGIC_HAS_LIBRAW
    outRawEngine = "rawpy-16bit";
#else
    outRawEngine = "raf-embedded";
#endif
  } else {
    outBuf.resize(kHeaderSlice);
    DWORD got = 0;
    if (!ReadFile(h, outBuf.data(), kHeaderSlice, &got, nullptr) || got < 24) {
      CloseHandle(h);
      return false;
    }
    outBuf.resize(got);
    outRawEngine = "standard";
  }
  CloseHandle(h);
  return true;
}

bool ExtractGpsFromFileHeader(const std::string& filePath, double& outLat, double& outLon) {
#ifdef PELAGIC_HAS_LIBRAW
  {
    // Non-FUJIFILM RAW formats: read GPS from LibRaw metadata (header-only open, no demosaic)
    const std::wstring wp = Utf8ToWide(filePath);
    const std::wstring ext = GetExtLowerW(wp);
    if (IsRawExt(ext) && ext != L".raf") {
      auto raw = std::make_unique<LibRaw>();
      if (raw->open_file(wp.c_str()) != LIBRAW_SUCCESS) return false;
      const auto& gps = raw->imgdata.other.parsed_gps;
      if (!gps.gpsparsed) return false;
      double lat = gps.latitude[0] + gps.latitude[1] / 60.0 + gps.latitude[2] / 3600.0;
      double lon = gps.longitude[0] + gps.longitude[1] / 60.0 + gps.longitude[2] / 3600.0;
      if (gps.latref == 'S' || gps.latref == 's') lat = -lat;
      if (gps.longref == 'W' || gps.longref == 'w') lon = -lon;
      if (!std::isfinite(lat) || !std::isfinite(lon) || (lat == 0.0 && lon == 0.0)) return false;
      outLat = lat;
      outLon = lon;
      return true;
    }
  }
#endif
  std::vector<uint8_t> buf;
  std::string unusedEngine;
  if (!ReadExifHeaderSlice(Utf8ToWide(filePath), buf, unusedEngine)) return false;
  return ExtractGpsFromJpegBytes(buf.data(), buf.size(), outLat, outLon);
}

// Optional fast path for Synology NAS: read existing lightweight @eaDir thumbnail (~20-50KB)
// instead of transferring a 10-80MB source photo over SMB.
// Caches per-directory @eaDir existence so non-Synology folders incur zero overhead.
bool TryReadSynologyEaDirThumb(const std::wstring& wPath, std::vector<uint8_t>& outBytes) {
  auto slash = wPath.find_last_of(L"\\/");
  if (slash == std::wstring::npos || slash == 0) return false;
  std::wstring dir = wPath.substr(0, slash);
  std::wstring base = wPath.substr(slash + 1);
  if (base.empty()) return false;

  std::wstring eaRoot = dir + L"\\@eaDir";
  std::wstring dirKey = ToLowerW(dir);
  bool hasEaDir = false;
  {
    static std::mutex s_eaMu;
    static std::unordered_map<std::wstring, bool> s_eaExists;
    std::lock_guard<std::mutex> lk(s_eaMu);
    auto it = s_eaExists.find(dirKey);
    if (it != s_eaExists.end()) {
      hasEaDir = it->second;
    } else {
      DWORD attr = GetFileAttributesW(eaRoot.c_str());
      hasEaDir = (attr != INVALID_FILE_ATTRIBUTES) && ((attr & FILE_ATTRIBUTE_DIRECTORY) != 0);
      if (s_eaExists.size() > 8192) s_eaExists.clear();
      s_eaExists.emplace(std::move(dirKey), hasEaDir);
    }
  }
  if (!hasEaDir) return false;

  const std::wstring itemDir = eaRoot + L"\\" + base + L"\\";
  static constexpr const wchar_t* kCandidates[] = {
      L"SYNOPHOTO_THUMB_M.jpg",
      L"SYNOPHOTO_THUMB_SM.jpg",
      L"SYNOPHOTO_THUMB_L.jpg",
      L"SYNOFILE_THUMB_M.jpg",
  };
  for (const wchar_t* cand : kCandidates) {
    if (ReadWholeFile(itemDir + cand, outBytes) && !outBytes.empty()) {
      return true;
    }
  }
  return false;
}

bool HasThumbCache(const std::string& filePath) {
  const std::wstring wPath = Utf8ToWide(filePath);
  std::wstring cacheJpgPath;
  if (!GetThumbCacheJpgPath(wPath, cacheJpgPath, false)) return false;
  DWORD attr = GetFileAttributesW(cacheJpgPath.c_str());
  return attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY) == 0;
}

bool GetThumbBinary(const std::string& filePath,
                    std::vector<uint8_t>& outBytes,
                    std::string& outMime,
                    bool* outGpsFound,
                    double* outGpsLat,
                    double* outGpsLon) {
  if (outGpsFound) *outGpsFound = false;
  if (outGpsLat) *outGpsLat = 0.0;
  if (outGpsLon) *outGpsLon = 0.0;
  const std::wstring wPath = Utf8ToWide(filePath);

  // 1) Local SSD cache (<hash>_v2.jpg): ZERO NAS / SMB round-trips!
  std::wstring cacheJpgPath;
  if (GetThumbCacheJpgPath(wPath, cacheJpgPath, false)) {
    if (ReadWholeFile(cacheJpgPath, outBytes) && !outBytes.empty()) {
      outMime = "image/jpeg";
      return true;
    }
  }

  auto saveAndReturnThumb = [&](const std::vector<uint8_t>& srcBytes, bool persistOrigDims) -> bool {
    std::vector<uint8_t> thumbJpeg;
    uint32_t origW = 0, origH = 0;
    if (ResizeToJpegThumbWic(srcBytes, 420, thumbJpeg, origW, origH) && !thumbJpeg.empty()) {
      if (GetThumbCacheJpgPath(wPath, cacheJpgPath, true)) {
        WriteWholeFile(cacheJpgPath, thumbJpeg.data(), thumbJpeg.size());
      }
      if (persistOrigDims && origW > 0 && origH > 0) {
        UpsertPhotoMetaInDb(filePath, static_cast<int>(origW), static_cast<int>(origH), 0, "");
      }
      outBytes = std::move(thumbJpeg);
      outMime = "image/jpeg";
      return true;
    }
    return false;
  };

  // 2) Optional Synology @eaDir fast path (~30KB transfer instead of 10-80MB source photo).
  // Never persist @eaDir thumbnail dimensions as the photo's original resolution!
  std::vector<uint8_t> eaBytes;
  if (TryReadSynologyEaDirThumb(wPath, eaBytes)) {
    if (saveAndReturnThumb(eaBytes, false)) {
      return true;
    }
  }

  // 3) Standard fallback: read source file (.RAF embedded JPEG or standard image) & WIC DCT decode
  PhotoBuffer photo;
  if (!ReadPhotoJpegOrBuffer(wPath, photo)) return false;

  // Opportunistically extract GPS from the already-read header bytes (zero extra I/O!)
  // Non-RAF RAW formats (ARW/NEF/CR3/...) keep GPS in container metadata that only LibRaw can read,
  // so skip the JPEG-header shortcut for them; ExtractGpsFromFileHeader() handles them later.
  const std::wstring thumbExt = GetExtLowerW(wPath);
  const bool gpsViaLibRawOnly = IsRawExt(thumbExt) && thumbExt != L".raf";
  if (!gpsViaLibRawOnly) {
    double gpsLat = 0.0, gpsLon = 0.0;
    const bool hasGps = ExtractGpsFromJpegBytes(
        photo.bytes.data(), std::min<size_t>(photo.bytes.size(), 128u * 1024u), gpsLat, gpsLon);
    UpsertPhotoGpsInDb(filePath, hasGps, gpsLat, gpsLon);
    if (outGpsFound) *outGpsFound = hasGps;
    if (outGpsLat) *outGpsLat = gpsLat;
    if (outGpsLon) *outGpsLon = gpsLon;
  }

  // Only persist dimensions from non-RAW full images (RAW embedded previews may be smaller than sensor size)
  if (saveAndReturnThumb(photo.bytes, !IsRawExt(thumbExt))) {
    return true;
  }

  outBytes = std::move(photo.bytes);
  outMime = photo.mime;
  return !outBytes.empty();
}

#ifdef PELAGIC_HAS_LIBRAW
bool EncodeRgb24ToJpegWic(const uint8_t* rgbData,
                          uint32_t width,
                          uint32_t height,
                          float quality,
                          std::vector<uint8_t>& outJpeg) {
  if (!rgbData || width == 0 || height == 0) return false;
  thread_local ComPtr<IWICImagingFactory> tlFactory;
  if (!tlFactory) {
    if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&tlFactory))) || !tlFactory) {
      return false;
    }
  }
  IWICImagingFactory* factory = tlFactory.Get();
  const UINT stride = width * 3u;
  const UINT bufSize = stride * height;

  ComPtr<IWICBitmap> bmp;
  if (FAILED(factory->CreateBitmapFromMemory(
          width, height, GUID_WICPixelFormat24bppRGB,
          stride, bufSize, const_cast<BYTE*>(rgbData), &bmp)) || !bmp) {
    return false;
  }

  ComPtr<IWICFormatConverter> converter;
  if (FAILED(factory->CreateFormatConverter(&converter)) ||
      FAILED(converter->Initialize(bmp.Get(), GUID_WICPixelFormat24bppBGR,
                                   WICBitmapDitherTypeNone, nullptr, 0.0,
                                   WICBitmapPaletteTypeCustom))) {
    return false;
  }

  ComPtr<IStream> memStream;
  if (FAILED(CreateStreamOnHGlobal(nullptr, TRUE, &memStream))) return false;

  ComPtr<IWICBitmapEncoder> encoder;
  if (FAILED(factory->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, &encoder)) ||
      FAILED(encoder->Initialize(memStream.Get(), WICBitmapEncoderNoCache))) {
    return false;
  }

  ComPtr<IWICBitmapFrameEncode> encFrame;
  ComPtr<IPropertyBag2> props;
  if (FAILED(encoder->CreateNewFrame(&encFrame, &props))) return false;

  if (props) {
    PROPBAG2 option{};
    option.pstrName = const_cast<LPOLESTR>(L"ImageQuality");
    VARIANT varValue;
    VariantInit(&varValue);
    varValue.vt = VT_R4;
    varValue.fltVal = quality;
    props->Write(1, &option, &varValue);
  }

  WICPixelFormatGUID pixFmt = GUID_WICPixelFormat24bppBGR;
  if (FAILED(encFrame->Initialize(props.Get())) ||
      FAILED(encFrame->SetSize(width, height)) ||
      FAILED(encFrame->SetPixelFormat(&pixFmt)) ||
      FAILED(encFrame->WriteSource(converter.Get(), nullptr)) ||
      FAILED(encFrame->Commit()) ||
      FAILED(encoder->Commit())) {
    return false;
  }

  STATSTG stat{};
  if (FAILED(memStream->Stat(&stat, STATFLAG_NONAME)) || stat.cbSize.QuadPart == 0) return false;
  LARGE_INTEGER zero{};
  memStream->Seek(zero, STREAM_SEEK_SET, nullptr);
  outJpeg.resize(static_cast<size_t>(stat.cbSize.QuadPart));
  ULONG bytesRead = 0;
  if (FAILED(memStream->Read(outJpeg.data(), static_cast<ULONG>(outJpeg.size()), &bytesRead)) ||
      bytesRead == 0) {
    return false;
  }
  outJpeg.resize(bytesRead);
  return true;
}

// True raw sensor demosaicing (14-bit X-Trans / Bayer) via LibRaw for authentic RAW editing & export
bool DemosaicRawToJpegLibRaw(const std::wstring& wPath,
                             std::vector<uint8_t>& outJpeg,
                             bool fullRes) {
  auto raw = std::make_unique<LibRaw>();
  auto& p = raw->imgdata.params;
  p.use_camera_wb = 1;
  p.output_color = 1; // sRGB
  p.output_bps = 8;
  // Clean white clip prevents dcraw blend mode's pink/magenta cast on clipped X-Trans clouds,
  // while pre-demosaic exp_preser below preserves full DR200/DR400 highlight roll-off!
  p.highlight = 0;
  p.no_auto_bright = 1; // Never blindly stretch moody low-key exposures!
  p.gamm[0] = 1.0 / 2.4; // Accurate sRGB gamma curve
  p.gamm[1] = 12.92;

  if (raw->open_file(wPath.c_str()) != LIBRAW_SUCCESS) return false;

  // Apply camera RAW midpoint calibration & DR200/DR400 exposure shift
  // with smooth highlight preservation before demosaicing!
  float calEv = raw->imgdata.makernotes.common.ExposureCalibrationShift;
  const ushort fujiDr = raw->imgdata.makernotes.fuji.DevelopmentDynamicRange;
  if ((!std::isfinite(calEv) || std::fabs(calEv) < 0.01f) &&
      (fujiDr == 200 || fujiDr == 400)) {
    calEv = (fujiDr == 400) ? -2.0f : -1.0f;
  }
  if (std::isfinite(calEv) && std::fabs(calEv) > 0.01f && std::fabs(calEv) <= 4.0f) {
    const float gainEv = -calEv;
    p.exp_correc = 1;
    p.exp_shift = std::clamp(std::pow(2.0f, gainEv), 0.25f, 8.0f);
    p.exp_preser = (gainEv > 0.95f) ? 1.0f : 0.65f;
  }

  if (fullRes) {
    // Full 40MP X-Trans 3-pass Markesteijn / AHD demosaic for final export!
    p.half_size = 0;
    p.user_qual = 3;
  } else {
    // Interactive Edit view: half_size produces a crisp 10MP (3864x2576) demosaic ~8x faster
    p.half_size =
        (raw->imgdata.sizes.raw_width > 4200 || raw->imgdata.sizes.raw_height > 4200) ? 1 : 0;
  }

  if (raw->unpack() != LIBRAW_SUCCESS) return false;
  if (raw->dcraw_process() != LIBRAW_SUCCESS) return false;

  int err = 0;
  libraw_processed_image_t* img = raw->dcraw_make_mem_image(&err);
  if (!img) return false;

  bool ok = false;
  if (img->type == LIBRAW_IMAGE_BITMAP && img->colors == 3 && img->bits == 8 &&
      img->width > 0 && img->height > 0) {
    ok = EncodeRgb24ToJpegWic(img->data, img->width, img->height, fullRes ? 0.97f : 0.94f, outJpeg);
  }
  LibRaw::dcraw_clear_mem(img);
  return ok && !outJpeg.empty();
}
#endif

bool GetFullPhotoBinary(const std::string& filePath,
                        std::vector<uint8_t>& outBytes,
                        std::string& outMime,
                        bool fullRes) {
  const std::wstring wPath = Utf8ToWide(filePath);
#ifdef PELAGIC_HAS_LIBRAW
  if (IsRawExt(GetExtLowerW(wPath))) {
    if (DemosaicRawToJpegLibRaw(wPath, outBytes, fullRes)) {
      outMime = "image/jpeg";
      return true;
    }
  }
#else
  (void)fullRes;
#endif
  PhotoBuffer photo;
  if (!ReadPhotoJpegOrBuffer(wPath, photo)) return false;
  outBytes = std::move(photo.bytes);
  outMime = std::move(photo.mime);
  return !outBytes.empty();
}

// Extracts FUJIFILM RAF embedded optical lens correction tables directly from FujiIFD:
//   0xf00b = GeometricDistortionParams, 0xf00f = ChromaticAberrationParams, 0xf010 = VignettingParams
json ExtractFujiRafEmbeddedLens(const std::wstring& wPath) {
  if (GetExtLowerW(wPath) != L".raf") return nullptr;
  HANDLE h = CreateFileW(wPath.c_str(), GENERIC_READ,
                         FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                         nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (h == INVALID_HANDLE_VALUE) return nullptr;

  LARGE_INTEGER fileSize{};
  uint8_t hdr[160]{};
  DWORD gotHdr = 0;
  if (!GetFileSizeEx(h, &fileSize) ||
      !ReadFile(h, hdr, sizeof(hdr), &gotHdr, nullptr) ||
      gotHdr < 108 ||
      std::memcmp(hdr, "FUJIFILMCCD-RAW", 15) != 0) {
    CloseHandle(h);
    return nullptr;
  }

  const uint32_t cfaOffset = ReadBE32(hdr + 100);
  const uint32_t cfaLength = ReadBE32(hdr + 104);
  if (cfaOffset == 0 || cfaLength < 64 ||
      static_cast<int64_t>(cfaOffset) >= fileSize.QuadPart) {
    CloseHandle(h);
    return nullptr;
  }

  const DWORD toRead = static_cast<DWORD>(std::min<int64_t>(
      65536, std::min<int64_t>(cfaLength, fileSize.QuadPart - cfaOffset)));
  std::vector<uint8_t> buf(toRead);
  LARGE_INTEGER seekPos{};
  seekPos.QuadPart = cfaOffset;
  DWORD got = 0;
  if (!SetFilePointerEx(h, seekPos, nullptr, FILE_BEGIN) ||
      !ReadFile(h, buf.data(), toRead, &got, nullptr) ||
      got < 32) {
    CloseHandle(h);
    return nullptr;
  }
  CloseHandle(h);
  buf.resize(got);

  const bool le = (buf[0] == 'I' && buf[1] == 'I');
  const bool be = (buf[0] == 'M' && buf[1] == 'M');
  if (!le && !be) return nullptr;

  auto rd16 = [&](size_t off) -> uint16_t {
    if (off + 2 > buf.size()) return 0;
    return le ? static_cast<uint16_t>(buf[off] | (buf[off + 1] << 8))
              : static_cast<uint16_t>((buf[off] << 8) | buf[off + 1]);
  };
  auto rd32 = [&](size_t off) -> uint32_t {
    if (off + 4 > buf.size()) return 0;
    return le ? (static_cast<uint32_t>(buf[off]) | (static_cast<uint32_t>(buf[off + 1]) << 8) |
                 (static_cast<uint32_t>(buf[off + 2]) << 16) | (static_cast<uint32_t>(buf[off + 3]) << 24))
              : ((static_cast<uint32_t>(buf[off]) << 24) | (static_cast<uint32_t>(buf[off + 1]) << 16) |
                 (static_cast<uint32_t>(buf[off + 2]) << 8) | static_cast<uint32_t>(buf[off + 3]));
  };

  auto readRationals = [&](size_t entryOff) -> std::vector<double> {
    std::vector<double> out;
    const uint16_t type = rd16(entryOff + 2);
    const uint32_t cnt = rd32(entryOff + 4);
    const uint32_t valOff = rd32(entryOff + 8);
    if ((type != 5 && type != 10) || cnt < 5 || cnt > 64) return out;
    if (static_cast<size_t>(valOff) + static_cast<size_t>(cnt) * 8 > buf.size()) return out;
    out.reserve(cnt);
    for (uint32_t i = 0; i < cnt; ++i) {
      const size_t p = static_cast<size_t>(valOff) + static_cast<size_t>(i) * 8;
      if (type == 10) {
        int32_t num = static_cast<int32_t>(rd32(p));
        int32_t den = static_cast<int32_t>(rd32(p + 4));
        out.push_back(den != 0 ? static_cast<double>(num) / static_cast<double>(den) : 0.0);
      } else {
        uint32_t num = rd32(p);
        uint32_t den = rd32(p + 4);
        out.push_back(den != 0 ? static_cast<double>(num) / static_cast<double>(den) : 0.0);
      }
    }
    return out;
  };

  json res = json::object();
  bool foundAny = false;

  auto parseFujiIfd = [&](size_t dirOff) {
    if (dirOff + 2 > buf.size()) return;
    const uint16_t count = rd16(dirOff);
    for (uint16_t i = 0; i < count; ++i) {
      const size_t e = dirOff + 2 + static_cast<size_t>(i) * 12;
      if (e + 12 > buf.size()) break;
      const uint16_t tag = rd16(e);
      if (tag == 0xf00b) {
        auto vals = readRationals(e);
        if (vals.size() >= 19) {
          const size_t n = std::min<size_t>(11, (vals.size() - 1) / 2);
          json knots = json::array();
          json dist = json::array();
          for (size_t k = 0; k < n; ++k) {
            knots.push_back(vals[1 + k]);
            dist.push_back(vals[1 + n + k]);
          }
          res["distKnots"] = std::move(knots);
          res["distVals"] = std::move(dist);
          foundAny = true;
        }
      } else if (tag == 0xf010) {
        auto vals = readRationals(e);
        if (vals.size() >= 19) {
          const size_t n = std::min<size_t>(11, (vals.size() - 1) / 2);
          json knots = json::array();
          json vig = json::array();
          for (size_t k = 0; k < n; ++k) {
            knots.push_back(vals[1 + k]);
            vig.push_back(vals[1 + n + k]);
          }
          res["vigKnots"] = std::move(knots);
          res["vigVals"] = std::move(vig);
          foundAny = true;
        }
      } else if (tag == 0xf00f) {
        auto vals = readRationals(e);
        if (vals.size() >= 28) {
          const size_t n = vals.size() >= 34 ? 11 : 9;
          json knots = json::array();
          json caR = json::array();
          json caB = json::array();
          for (size_t k = 0; k < n; ++k) {
            knots.push_back(vals[1 + k]);
            caR.push_back(vals[1 + n + k]);
            caB.push_back(vals[1 + 2 * n + k]);
          }
          res["caKnots"] = std::move(knots);
          res["caR"] = std::move(caR);
          res["caB"] = std::move(caB);
          foundAny = true;
        }
      }
    }
  };

  const uint32_t ifd0Off = rd32(4);
  if (ifd0Off + 2 <= buf.size()) {
    const uint16_t count = rd16(ifd0Off);
    for (uint16_t i = 0; i < count; ++i) {
      const size_t e = static_cast<size_t>(ifd0Off) + 2 + static_cast<size_t>(i) * 12;
      if (e + 12 > buf.size()) break;
      const uint16_t tag = rd16(e);
      if (tag == 0xf000) {
        parseFujiIfd(rd32(e + 8));
      } else if (tag == 0xf00b || tag == 0xf00f || tag == 0xf010) {
        parseFujiIfd(ifd0Off);
        break;
      }
    }
  }

  return foundAny ? res : nullptr;
}

#ifdef PELAGIC_HAS_LIBRAW
json ExtractRawMetaLibRaw(const std::wstring& wPath) {
  auto raw = std::make_unique<LibRaw>();
  if (raw->open_file(wPath.c_str()) != LIBRAW_SUCCESS) return nullptr;
  const auto& idata = raw->imgdata.idata;
  const auto& other = raw->imgdata.other;
  const auto& lens = raw->imgdata.lens;
  const auto& sizes = raw->imgdata.sizes;
  json exif = json::object();
  if (idata.make[0]) exif["make"] = std::string(idata.make);
  if (idata.model[0]) exif["model"] = std::string(idata.model);
  if (lens.Lens[0]) {
    exif["lensModel"] = std::string(lens.Lens);
  } else if (lens.makernotes.Lens[0]) {
    exif["lensModel"] = std::string(lens.makernotes.Lens);
  }
  if (other.focal_len > 0.0f) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.0fmm", other.focal_len);
    exif["focalLength"] = std::string(buf);
  }
  if (other.aperture > 0.0f) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "f/%.1f", other.aperture);
    exif["aperture"] = std::string(buf);
  }
  if (other.shutter > 0.0f) {
    char buf[32];
    if (other.shutter < 1.0f) {
      std::snprintf(buf, sizeof(buf), "1/%.0fs", 1.0f / other.shutter);
    } else {
      std::snprintf(buf, sizeof(buf), "%.1fs", other.shutter);
    }
    exif["shutterSpeed"] = std::string(buf);
  }
  if (other.iso_speed > 0.0f) {
    exif["iso"] = static_cast<int>(std::round(other.iso_speed));
  }
  if (other.timestamp > 0) {
    std::tm tmVal{};
    localtime_s(&tmVal, &other.timestamp);
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%04d:%02d:%02d %02d:%02d:%02d",
                  tmVal.tm_year + 1900, tmVal.tm_mon + 1, tmVal.tm_mday,
                  tmVal.tm_hour, tmVal.tm_min, tmVal.tm_sec);
    exif["dateTime"] = std::string(buf);
  }
  if (sizes.iwidth > 0 && sizes.iheight > 0) {
    const bool swapped = (sizes.flip == 5 || sizes.flip == 6);
    exif["width"] = static_cast<int>(swapped ? sizes.iheight : sizes.iwidth);
    exif["height"] = static_cast<int>(swapped ? sizes.iwidth : sizes.iheight);
  }
  const auto& gps = other.parsed_gps;
  if (gps.gpsparsed) {
    double lat = gps.latitude[0] + gps.latitude[1] / 60.0 + gps.latitude[2] / 3600.0;
    double lon = gps.longitude[0] + gps.longitude[1] / 60.0 + gps.longitude[2] / 3600.0;
    if (gps.latref == 'S' || gps.latref == 's') lat = -lat;
    if (gps.longref == 'W' || gps.longref == 'w') lon = -lon;
    if (std::isfinite(lat) && std::isfinite(lon) && (lat != 0.0 || lon != 0.0)) {
      exif["gpsLat"] = lat;
      exif["gpsLon"] = lon;
    }
  }
  const auto& nikonPc = raw->imgdata.makernotes.nikon.PictureControlName;
  if (nikonPc[0]) {
    const size_t pcLen = strnlen(nikonPc, sizeof(raw->imgdata.makernotes.nikon.PictureControlName));
    std::string pc(nikonPc, pcLen);
    while (!pc.empty() && (pc.back() == ' ' || pc.back() == '\0')) pc.pop_back();
    if (!pc.empty()) {
      bool allUpper = true;
      bool hasAlpha = false;
      for (unsigned char ch : pc) {
        if (std::isalpha(ch)) {
          hasAlpha = true;
          if (!std::isupper(ch)) {
            allUpper = false;
            break;
          }
        }
      }
      if (hasAlpha && allUpper) {
        bool wordStart = true;
        for (char& ch : pc) {
          unsigned char uch = static_cast<unsigned char>(ch);
          if (std::isalpha(uch)) {
            ch = wordStart ? static_cast<char>(std::toupper(uch))
                           : static_cast<char>(std::tolower(uch));
            wordStart = false;
          } else {
            wordStart = true;
          }
        }
      }
      exif["filmSimulationTag"] = std::move(pc);
    }
  }
  exif["isRaw"] = true;
  exif["rawEngine"] = "rawpy-16bit";
  return exif;
}
#endif

json HandleLoadPhotoMeta(const std::string& filePath) {
  const std::wstring wPath = Utf8ToWide(filePath);
  const std::string name = WideToUtf8(GetBaseNameW(wPath));
  const std::wstring ext = GetExtLowerW(wPath);
  json embeddedLens = ExtractFujiRafEmbeddedLens(wPath);

#ifdef PELAGIC_HAS_LIBRAW
  if (IsRawExt(ext) && ext != L".raf") {
    json nativeExif = ExtractRawMetaLibRaw(wPath);
    if (!nativeExif.is_null()) {
      json resp = {
          {"filePath", filePath},
          {"name", name},
          {"rawEngine", "rawpy-16bit"},
          {"nativeExif", std::move(nativeExif)},
      };
      // TIFF-based RAW (ARW/CR2/DNG/...): ship the header when LibRaw did not populate a profile
      // so the UI can read the MakerNote camera profile (Creative Look / Picture Style / Photo Style).
      if (!resp["nativeExif"].contains("filmSimulationTag")) {
        std::vector<uint8_t> head;
        if (ReadFileHead(wPath, 384u * 1024u, head) && head.size() > 8 &&
            ((head[0] == 'I' && head[1] == 'I') || (head[0] == 'M' && head[1] == 'M'))) {
          resp["exifBase64"] = Base64Encode(head.data(), head.size());
        }
      }
      return resp;
    }
  }
#endif

  // Fast path: read ONLY 128KB EXIF header slice instead of transferring 20-80MB over NAS!
  std::vector<uint8_t> headerSlice;
  std::string rawEngine = "standard";
  if (ReadExifHeaderSlice(wPath, headerSlice, rawEngine) && !headerSlice.empty()) {
    json resp = {
        {"filePath", filePath},
        {"name", name},
        {"exifBase64", Base64Encode(headerSlice.data(), headerSlice.size())},
        {"rawEngine", rawEngine},
    };
    if (!embeddedLens.is_null()) resp["embeddedLens"] = std::move(embeddedLens);
    return resp;
  }

  PhotoBuffer photo;
  if (!ReadPhotoJpegOrBuffer(wPath, photo)) {
    json resp = {{"filePath", filePath}, {"name", name}, {"rawEngine", "standard"}};
    if (!embeddedLens.is_null()) resp["embeddedLens"] = std::move(embeddedLens);
    return resp;
  }
  const size_t exifLen = std::min<size_t>(photo.bytes.size(), 128u * 1024u);
  json resp = {
      {"filePath", filePath},
      {"name", name},
      {"exifBase64", Base64Encode(photo.bytes.data(), exifLen)},
      {"rawEngine", photo.rawEngine},
  };
  if (!embeddedLens.is_null()) resp["embeddedLens"] = std::move(embeddedLens);
  return resp;
}

void PruneThumbCache(uint64_t maxBytes) {
  const std::wstring cacheRoot = GetThumbCacheRoot();
  if (cacheRoot.empty()) return;

  struct CacheFile {
    std::wstring path;
    uint64_t size;
    uint64_t accessTime;
  };
  std::vector<CacheFile> entries;
  uint64_t totalSize = 0;

  WIN32_FIND_DATAW shardFd{};
  HANDLE hShard = FindFirstFileExW((cacheRoot + L"\\*").c_str(), FindExInfoBasic, &shardFd,
                                   FindExSearchNameMatch, nullptr, FIND_FIRST_EX_LARGE_FETCH);
  if (hShard == INVALID_HANDLE_VALUE) return;
  do {
    if (!(shardFd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
    std::wstring subName(shardFd.cFileName);
    if (subName == L"." || subName == L"..") continue;
    std::wstring shardPath = cacheRoot + L"\\" + subName;

    WIN32_FIND_DATAW fFd{};
    HANDLE hFile = FindFirstFileExW((shardPath + L"\\*").c_str(), FindExInfoBasic, &fFd,
                                    FindExSearchNameMatch, nullptr, FIND_FIRST_EX_LARGE_FETCH);
    if (hFile == INVALID_HANDLE_VALUE) continue;
    do {
      if (fFd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
      uint64_t sz = (static_cast<uint64_t>(fFd.nFileSizeHigh) << 32) | fFd.nFileSizeLow;
      ULARGE_INTEGER at{};
      at.LowPart = fFd.ftLastAccessTime.dwLowDateTime;
      at.HighPart = fFd.ftLastAccessTime.dwHighDateTime;
      totalSize += sz;
      entries.push_back({shardPath + L"\\" + fFd.cFileName, sz, at.QuadPart});
    } while (FindNextFileW(hFile, &fFd));
    FindClose(hFile);
  } while (FindNextFileW(hShard, &shardFd));
  FindClose(hShard);

  if (totalSize <= maxBytes) return;

  // Evict oldest accessed files until cache is back under 85% of budget
  std::sort(entries.begin(), entries.end(), [](const CacheFile& a, const CacheFile& b) {
    return a.accessTime < b.accessTime;
  });
  const uint64_t targetSize = (maxBytes * 85) / 100;
  for (const auto& e : entries) {
    if (totalSize <= targetSize) break;
    if (DeleteFileW(e.path.c_str())) {
      totalSize = (totalSize > e.size) ? (totalSize - e.size) : 0;
    }
  }
}

std::atomic<bool> g_uiLangEn{PRIMARYLANGID(GetUserDefaultUILanguage()) != LANG_JAPANESE};

void SetUiLanguage(const std::string& lang) {
  g_uiLangEn.store(lang == "en", std::memory_order_relaxed);
}

json HandleOpenFilesDialog(HWND owner) {
  json paths = json::array();
  ComPtr<IFileOpenDialog> dlg;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
                              IID_PPV_ARGS(&dlg)))) {
    return paths;
  }

  DWORD opts = 0;
  dlg->GetOptions(&opts);
  dlg->SetOptions(opts | FOS_ALLOWMULTISELECT | FOS_FILEMUSTEXIST | FOS_FORCEFILESYSTEM);
  const bool en = g_uiLangEn.load(std::memory_order_relaxed);
  dlg->SetTitle(en ? L"Select RAW / Photos" : L"RAW / 写真を選択");

  const COMDLG_FILTERSPEC filters[] = {
      {en ? L"RAW & Images" : L"RAW & 画像", L"*.raf;*.arw;*.cr2;*.cr3;*.nef;*.nrw;*.orf;*.rw2;*.dng;*.pef;*.srw;*.jpg;*.jpeg;*.png;*.webp"},
      {en ? L"All Files" : L"すべてのファイル", L"*.*"},
  };
  dlg->SetFileTypes(ARRAYSIZE(filters), filters);

  if (SUCCEEDED(dlg->Show(owner))) {
    ComPtr<IShellItemArray> items;
    if (SUCCEEDED(dlg->GetResults(&items))) {
      DWORD count = 0;
      items->GetCount(&count);
      for (DWORD i = 0; i < count; ++i) {
        ComPtr<IShellItem> item;
        if (SUCCEEDED(items->GetItemAt(i, &item))) {
          PWSTR pszPath = nullptr;
          if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &pszPath)) && pszPath) {
            paths.push_back(WideToUtf8(pszPath));
            CoTaskMemFree(pszPath);
          }
        }
      }
    }
  }
  return paths;
}

std::string ShowOpenFolderDialog(HWND owner) {
  ComPtr<IFileOpenDialog> dlg;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
                              IID_PPV_ARGS(&dlg)))) {
    return "";
  }

  DWORD opts = 0;
  dlg->GetOptions(&opts);
  dlg->SetOptions(opts | FOS_PICKFOLDERS | FOS_PATHMUSTEXIST | FOS_FORCEFILESYSTEM);
  dlg->SetTitle(g_uiLangEn.load(std::memory_order_relaxed)
                    ? L"Select Photo Folder (Local / NAS)"
                    : L"写真フォルダを選択（ローカル / NAS 対応）");

  if (SUCCEEDED(dlg->Show(owner))) {
    ComPtr<IShellItem> item;
    if (SUCCEEDED(dlg->GetResult(&item))) {
      PWSTR pszPath = nullptr;
      if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &pszPath)) && pszPath) {
        std::string result = WideToUtf8(pszPath);
        CoTaskMemFree(pszPath);
        return result;
      }
    }
  }
  return "";
}

std::string ShowExportFolderDialog(HWND owner) {
  ComPtr<IFileOpenDialog> dlg;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
                              IID_PPV_ARGS(&dlg)))) {
    return "";
  }

  DWORD opts = 0;
  dlg->GetOptions(&opts);
  dlg->SetOptions(opts | FOS_PICKFOLDERS | FOS_PATHMUSTEXIST | FOS_FORCEFILESYSTEM);
  dlg->SetTitle(g_uiLangEn.load(std::memory_order_relaxed)
                    ? L"Select Export Destination Folder"
                    : L"書き出し先フォルダを選択");

  if (SUCCEEDED(dlg->Show(owner))) {
    ComPtr<IShellItem> item;
    if (SUCCEEDED(dlg->GetResult(&item))) {
      PWSTR pszPath = nullptr;
      if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &pszPath)) && pszPath) {
        std::string result = WideToUtf8(pszPath);
        CoTaskMemFree(pszPath);
        return result;
      }
    }
  }
  return "";
}

json HandleWriteExportFileToDir(const std::string& dirPath,
                                const std::string& fileName,
                                const std::string& dataUrl) {
  if (dirPath.empty() || fileName.empty()) {
    return json{{"saved", false}};
  }
  std::wstring wDir = Utf8ToWide(dirPath);
  while (!wDir.empty() && (wDir.back() == L'\\' || wDir.back() == L'/')) wDir.pop_back();
  DWORD dirAttr = GetFileAttributesW(wDir.c_str());
  if (dirAttr == INVALID_FILE_ATTRIBUTES || !(dirAttr & FILE_ATTRIBUTE_DIRECTORY)) {
    return json{{"saved", false}};
  }

  // Sanitize filename (strip any directory components & illegal Win32 filename characters)
  std::wstring wName = GetBaseNameW(Utf8ToWide(fileName));
  for (wchar_t& ch : wName) {
    if (ch == L':' || ch == L'*' || ch == L'?' || ch == L'"' || ch == L'<' || ch == L'>' || ch == L'|') {
      ch = L'_';
    }
  }
  if (wName.empty()) wName = L"pelagic_export.jpg";

  auto dot = wName.find_last_of(L'.');
  std::wstring stem = (dot != std::wstring::npos) ? wName.substr(0, dot) : wName;
  std::wstring ext = (dot != std::wstring::npos) ? wName.substr(dot) : L"";

  std::wstring savePath = wDir + L"\\" + wName;
  int suffix = 1;
  while (GetFileAttributesW(savePath.c_str()) != INVALID_FILE_ATTRIBUTES && suffix < 10000) {
    savePath = wDir + L"\\" + stem + L"_" + std::to_wstring(suffix++) + ext;
  }

  auto comma = dataUrl.find(',');
  std::string b64 = (comma != std::string::npos) ? dataUrl.substr(comma + 1) : dataUrl;
  std::vector<uint8_t> bytes;
  if (!Base64Decode(b64, bytes)) {
    return json{{"saved", false}};
  }

  if (!WriteWholeFileAtomic(savePath, bytes.data(), bytes.size())) {
    return json{{"saved", false}};
  }

  return json{
      {"saved", true},
      {"filePath", WideToUtf8(savePath)},
  };
}

json HandleSaveExportFile(HWND owner, const std::string& defaultName, const std::string& dataUrl) {
  ComPtr<IFileSaveDialog> dlg;
  if (FAILED(CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER,
                              IID_PPV_ARGS(&dlg)))) {
    return json{{"saved", false}};
  }

  const bool en = g_uiLangEn.load(std::memory_order_relaxed);
  dlg->SetTitle(en ? L"Save Exported Photo" : L"現像した写真を保存");
  const COMDLG_FILTERSPEC filters[] = {
      {en ? L"JPEG Image" : L"JPEG 画像", L"*.jpg;*.jpeg"},
      {en ? L"PNG Image" : L"PNG 画像", L"*.png"},
      {en ? L"WebP Image" : L"WebP 画像", L"*.webp"},
  };
  dlg->SetFileTypes(ARRAYSIZE(filters), filters);

  std::wstring wDefault = Utf8ToWide(defaultName);
  std::wstring ext = GetExtLowerW(wDefault);
  if (ext == L".png") {
    dlg->SetFileTypeIndex(2);
    dlg->SetDefaultExtension(L"png");
  } else if (ext == L".webp") {
    dlg->SetFileTypeIndex(3);
    dlg->SetDefaultExtension(L"webp");
  } else {
    dlg->SetFileTypeIndex(1);
    dlg->SetDefaultExtension(L"jpg");
  }
  if (!wDefault.empty()) {
    dlg->SetFileName(wDefault.c_str());
  }

  if (FAILED(dlg->Show(owner))) {
    return json{{"saved", false}};
  }

  ComPtr<IShellItem> item;
  if (FAILED(dlg->GetResult(&item))) {
    return json{{"saved", false}};
  }

  PWSTR pszPath = nullptr;
  if (FAILED(item->GetDisplayName(SIGDN_FILESYSPATH, &pszPath)) || !pszPath) {
    return json{{"saved", false}};
  }
  std::wstring savePath(pszPath);
  CoTaskMemFree(pszPath);

  auto comma = dataUrl.find(',');
  std::string b64 = (comma != std::string::npos) ? dataUrl.substr(comma + 1) : dataUrl;
  std::vector<uint8_t> bytes;
  if (!Base64Decode(b64, bytes)) {
    return json{{"saved", false}};
  }

  HANDLE h = CreateFileW(savePath.c_str(), GENERIC_WRITE, 0, nullptr,
                         CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (h == INVALID_HANDLE_VALUE) {
    return json{{"saved", false}};
  }

  DWORD written = 0;
  BOOL ok = WriteFile(h, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr);
  CloseHandle(h);
  if (!ok || written != bytes.size()) {
    return json{{"saved", false}};
  }

  return json{
      {"saved", true},
      {"filePath", WideToUtf8(savePath)},
  };
}

} // namespace pelagic
