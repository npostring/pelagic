#include "bridge.hpp"
#include "catalog_db.hpp"
#include "generated/embedded_ui.hpp"
#include <miniz.h>

#include <windows.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <wrl.h>
#include <wrl/event.h>
#include <WebView2.h>
#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
using json = nlohmann::json;

namespace {

void PostJsonReplyFromAnyThread(const json& reply);

constexpr UINT IDI_APP_ICON = 101;
constexpr UINT WM_APP_IPC_REPLY = WM_APP + 101;
constexpr UINT WM_APP_MAXIMIZE_NOTIFY = WM_APP + 102;
constexpr UINT WM_APP_RESOURCE_READY = WM_APP + 103;
constexpr UINT_PTR TIMER_SPLASH_FAILSAFE = 9001;
constexpr wchar_t kWindowClass[] = L"PelagicMainWindowClass";
constexpr wchar_t kSplashClass[] = L"PelagicSplashWindowClass";

struct PendingBinaryResource {
  ComPtr<ICoreWebView2Environment> env;
  ComPtr<ICoreWebView2WebResourceRequestedEventArgs> args;
  ComPtr<ICoreWebView2Deferral> deferral;
  std::vector<uint8_t> bytes;
  std::string mime;
  bool ok = false;
};

// Persistent 6-thread thumbnail pool with instant epoch cancellation & FIFO viewport priority!
struct ThumbTask {
  PendingBinaryResource* job = nullptr;
  std::string filePath;
  uint64_t epoch = 0;
};

class ThumbWorkerPool {
 public:
  void Start(int numWorkers = 6) {
    std::lock_guard<std::mutex> lk(mu_);
    if (started_) return;
    started_ = true;
    stop_ = false;
    for (int i = 0; i < numWorkers; ++i) {
      workers_.emplace_back([this]() { WorkerLoop(); });
    }
  }

  void Stop() {
    std::deque<ThumbTask> leftover;
    {
      std::lock_guard<std::mutex> lk(mu_);
      stop_ = true;
      leftover.swap(queue_);
    }
    cv_.notify_all();
    for (auto& t : workers_) {
      if (t.joinable()) t.join();
    }
    workers_.clear();
    for (auto& task : leftover) {
      delete task.job;
    }
  }

  uint64_t CurrentEpoch() const { return epoch_.load(); }
  bool IsBusy() const { return activeCount_.load() > 0; }

  void SetActiveGeneration(uint64_t newGen, HWND mainHwnd) {
    uint64_t prev = epoch_.load();
    while (newGen > prev && !epoch_.compare_exchange_weak(prev, newGen)) {}
    std::vector<ThumbTask> canceled;
    {
      std::lock_guard<std::mutex> lk(mu_);
      std::deque<ThumbTask> kept;
      for (auto& task : queue_) {
        if (task.epoch > 0 && task.epoch < epoch_.load()) {
          canceled.push_back(std::move(task));
        } else {
          kept.push_back(std::move(task));
        }
      }
      queue_.swap(kept);
      if (!canceled.empty()) {
        activeCount_.fetch_sub(static_cast<int>(canceled.size()));
      }
    }
    for (auto& task : canceled) {
      task.job->ok = false;
      if (!mainHwnd ||
          !PostMessageW(mainHwnd, WM_APP_RESOURCE_READY, 0,
                        reinterpret_cast<LPARAM>(task.job))) {
        delete task.job;
      }
    }
  }

  void Enqueue(PendingBinaryResource* job, std::string filePath, uint64_t reqGen, HWND mainHwnd) {
    // Reject immediately if this request already belongs to a superseded screen generation
    if (reqGen > 0 && reqGen < epoch_.load()) {
      job->ok = false;
      if (!mainHwnd ||
          !PostMessageW(mainHwnd, WM_APP_RESOURCE_READY, 0,
                        reinterpret_cast<LPARAM>(job))) {
        delete job;
      }
      return;
    }
    {
      std::lock_guard<std::mutex> lk(mu_);
      // FIFO: preserve exact top-to-bottom, left-to-right order requested by the UI!
      queue_.push_back(ThumbTask{job, std::move(filePath), reqGen});
      activeCount_.fetch_add(1);
    }
    cv_.notify_one();
  }

 private:
  void WorkerLoop();

  std::mutex mu_;
  std::condition_variable cv_;
  std::deque<ThumbTask> queue_;
  std::vector<std::thread> workers_;
  std::atomic<uint64_t> epoch_{1};
  std::atomic<int> activeCount_{0};
  bool started_ = false;
  bool stop_ = false;
};

ThumbWorkerPool g_thumbPool;

// Idle low-priority background thumbnail pre-warmer:
// Generates local SSD thumbnails quietly while foreground viewport requests are idle.
class ThumbPrewarmer {
 public:
  void Start(int numWorkers = 2) {
    std::lock_guard<std::mutex> lk(mu_);
    if (started_) return;
    started_ = true;
    stop_ = false;
    for (int i = 0; i < numWorkers; ++i) {
      workers_.emplace_back([this]() { WorkerLoop(); });
    }
  }

  void Stop() {
    {
      std::lock_guard<std::mutex> lk(mu_);
      stop_ = true;
      queue_.clear();
    }
    cv_.notify_all();
    for (auto& t : workers_) {
      if (t.joinable()) t.join();
    }
    workers_.clear();
  }

  void SetTargets(std::vector<std::string> paths) {
    bool emitCleared = false;
    {
      std::lock_guard<std::mutex> lk(mu_);
      generation_.fetch_add(1, std::memory_order_relaxed);
      total_ = paths.size();
      done_ = 0;
      workDone_ = 0;
      lastEmitTick_ = 0;
      queue_.assign(std::make_move_iterator(paths.begin()),
                    std::make_move_iterator(paths.end()));
      if (queue_.empty() && activeEmitted_) {
        activeEmitted_ = false;
        emitCleared = true;
      }
    }
    if (emitCleared) {
      PostJsonReplyFromAnyThread(json{
          {"type", "prewarm-progress"},
          {"active", false},
          {"done", 0},
          {"total", 0},
      });
    }
    cv_.notify_all();
  }

  void PauseForMs(uint64_t ms) {
    pauseUntilTick_.store(GetTickCount64() + ms, std::memory_order_relaxed);
  }

 private:
  void WorkerLoop();

  std::mutex mu_;
  std::condition_variable cv_;
  std::deque<std::string> queue_;
  std::vector<std::thread> workers_;
  std::atomic<uint64_t> pauseUntilTick_{0};
  std::atomic<uint64_t> generation_{0};
  size_t total_ = 0;
  size_t done_ = 0;
  size_t workDone_ = 0;
  int inFlight_ = 0;
  uint64_t lastEmitTick_ = 0;
  bool activeEmitted_ = false;
  bool started_ = false;
  bool stop_ = false;
};

ThumbPrewarmer g_thumbPrewarmer;

// Sequential SQLite write worker: prevents detached-thread storms during batch edits / AI indexing
// and drains all pending DB writes cleanly before CloseCatalogDb() on shutdown.
class DbTaskQueue {
 public:
  void Start() {
    std::lock_guard<std::mutex> lk(mu_);
    if (started_) return;
    started_ = true;
    stop_ = false;
    worker_ = std::thread([this]() { WorkerLoop(); });
  }

  void Stop() {
    {
      std::lock_guard<std::mutex> lk(mu_);
      if (!started_) return;
      stop_ = true;
    }
    cv_.notify_all();
    if (worker_.joinable()) worker_.join();
    started_ = false;
  }

  void Enqueue(std::function<void()> fn) {
    {
      std::lock_guard<std::mutex> lk(mu_);
      if (stop_) return;
      queue_.push_back(std::move(fn));
    }
    cv_.notify_one();
  }

 private:
  void WorkerLoop() {
    while (true) {
      std::function<void()> fn;
      {
        std::unique_lock<std::mutex> lk(mu_);
        cv_.wait(lk, [this]() { return stop_ || !queue_.empty(); });
        if (queue_.empty()) {
          if (stop_) break;
          continue;
        }
        fn = std::move(queue_.front());
        queue_.pop_front();
      }
      if (fn) fn();
    }
  }

  std::mutex mu_;
  std::condition_variable cv_;
  std::deque<std::function<void()>> queue_;
  std::thread worker_;
  bool started_ = false;
  bool stop_ = false;
};

DbTaskQueue g_dbQueue;

struct AppState {
  HWND hwnd = nullptr;
  HWND splashHwnd = nullptr;
  int pendingShowCmd = SW_SHOW;
  bool mainShown = false;
  ComPtr<ICoreWebView2Controller> controller;
  ComPtr<ICoreWebView2> webview;
  std::atomic<bool> closing{false};
  bool lastMaximized = false;
};

AppState g_app;

void ThumbWorkerPool::WorkerLoop() {
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  while (true) {
    ThumbTask task;
    {
      std::unique_lock<std::mutex> lk(mu_);
      cv_.wait(lk, [this]() { return stop_ || !queue_.empty(); });
      if (stop_) break;
      task = std::move(queue_.front());
      queue_.pop_front();
    }
    bool thumbGpsFound = false;
    double thumbGpsLat = 0.0, thumbGpsLon = 0.0;
    const bool thumbOk =
        !g_app.closing.load() && (task.epoch == 0 || task.epoch >= epoch_.load()) &&
        pelagic::GetThumbBinary(task.filePath, task.job->bytes, task.job->mime,
                                &thumbGpsFound, &thumbGpsLat, &thumbGpsLon);
    task.job->ok = thumbOk;
    activeCount_.fetch_sub(1);
    if (g_app.closing.load() || !g_app.hwnd ||
        !PostMessageW(g_app.hwnd, WM_APP_RESOURCE_READY, 0,
                      reinterpret_cast<LPARAM>(task.job))) {
      delete task.job;
    }
    // Notify UI immediately if GetThumbBinary already extracted GPS in the same read,
    // otherwise scan header for cached/@eaDir photos without delaying the UI paint.
    if (thumbOk && !g_app.closing.load()) {
      if (thumbGpsFound) {
        PostJsonReplyFromAnyThread(json{
            {"type", "gps-found"},
            {"path", task.filePath},
            {"lat", thumbGpsLat},
            {"lon", thumbGpsLon},
        });
      } else if (!pelagic::HasPhotoGpsCheckedInDb(task.filePath)) {
        double lat = 0.0, lon = 0.0;
        const bool found = pelagic::ExtractGpsFromFileHeader(task.filePath, lat, lon);
        pelagic::UpsertPhotoGpsInDb(task.filePath, found, lat, lon);
        if (found) {
          PostJsonReplyFromAnyThread(json{
              {"type", "gps-found"},
              {"path", task.filePath},
              {"lat", lat},
              {"lon", lon},
          });
        }
      }
    }
  }
  CoUninitialize();
}

void ThumbPrewarmer::WorkerLoop() {
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  // Use below-normal CPU priority without THREAD_MODE_BACKGROUND_BEGIN (which drops SMB I/O
  // to IoPriorityVeryLow and severely throttles network HDD throughput); foreground yielding
  // is already enforced via g_thumbPool.IsBusy() and pauseUntilTick_.
  SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
  std::vector<uint8_t> discardBytes;
  std::string discardMime;
  while (true) {
    std::string path;
    uint64_t myGen = 0;
    {
      std::unique_lock<std::mutex> lk(mu_);
      cv_.wait(lk, [this]() { return stop_ || !queue_.empty(); });
      if (stop_) break;
      path = std::move(queue_.front());
      queue_.pop_front();
      myGen = generation_.load(std::memory_order_relaxed);
      ++inFlight_;
    }
    bool didWork = false;
    if (!g_app.closing.load() && myGen == generation_.load(std::memory_order_relaxed)) {
      const bool hasCache = pelagic::HasThumbCache(path);
      const bool gpsChecked = pelagic::HasPhotoGpsCheckedInDb(path);
      if (!hasCache || !gpsChecked) {
        didWork = true;
        // Always yield to foreground viewport thumbnail requests and temporary Explorer I/O pauses
        while (!stop_ && !g_app.closing.load() &&
               myGen == generation_.load(std::memory_order_relaxed) &&
               (g_thumbPool.IsBusy() ||
                GetTickCount64() < pauseUntilTick_.load(std::memory_order_relaxed))) {
          std::this_thread::sleep_for(std::chrono::milliseconds(80));
        }
        if (!stop_ && !g_app.closing.load() &&
            myGen == generation_.load(std::memory_order_relaxed)) {
          bool thumbGpsFound = false;
          double thumbGpsLat = 0.0, thumbGpsLon = 0.0;
          // Generate thumbnail first when uncached so GPS is extracted from the same single read
          // (avoids redundant double SMB open + HDD seek per uncached photo).
          if (!hasCache) {
            discardBytes.clear();
            pelagic::GetThumbBinary(path, discardBytes, discardMime,
                                    &thumbGpsFound, &thumbGpsLat, &thumbGpsLon);
            if (thumbGpsFound) {
              PostJsonReplyFromAnyThread(json{
                  {"type", "gps-found"},
                  {"path", path},
                  {"lat", thumbGpsLat},
                  {"lon", thumbGpsLon},
              });
            }
          }
          // Fallback header GPS scan only when still unchecked (already-cached thumbs or @eaDir hits)
          if (!gpsChecked && !stop_ && !g_app.closing.load() &&
              !pelagic::HasPhotoGpsCheckedInDb(path)) {
            double lat = 0.0, lon = 0.0;
            const bool found = pelagic::ExtractGpsFromFileHeader(path, lat, lon);
            pelagic::UpsertPhotoGpsInDb(path, found, lat, lon);
            if (found) {
              PostJsonReplyFromAnyThread(json{
                  {"type", "gps-found"},
                  {"path", path},
                  {"lat", lat},
                  {"lon", lon},
              });
            }
          }
        }
      }
    }

    bool shouldEmit = false;
    bool emitActive = false;
    size_t emitDone = 0;
    size_t emitTotal = 0;
    {
      std::lock_guard<std::mutex> lk(mu_);
      --inFlight_;
      if (myGen == generation_.load(std::memory_order_relaxed)) {
        ++done_;
        if (didWork) ++workDone_;
        const bool finished = queue_.empty() && inFlight_ == 0;
        const uint64_t now = GetTickCount64();
        if (finished) {
          if (activeEmitted_) {
            activeEmitted_ = false;
            shouldEmit = true;
            emitActive = false;
            emitDone = total_;
            emitTotal = total_;
          }
        } else if (workDone_ > 0 && (!activeEmitted_ || now - lastEmitTick_ >= 350)) {
          activeEmitted_ = true;
          lastEmitTick_ = now;
          shouldEmit = true;
          emitActive = true;
          emitDone = done_;
          emitTotal = total_;
        }
      }
    }
    if (shouldEmit && !stop_ && !g_app.closing.load()) {
      PostJsonReplyFromAnyThread(json{
          {"type", "prewarm-progress"},
          {"active", emitActive},
          {"done", emitDone},
          {"total", emitTotal},
      });
    }
    if (g_app.closing.load()) break;
  }
  CoUninitialize();
}

void ResizeWebView();

void ShowMainAndCloseSplash() {
  if (g_app.mainShown || !g_app.hwnd) return;
  g_app.mainShown = true;
  KillTimer(g_app.hwnd, TIMER_SPLASH_FAILSAFE);
  ShowWindow(g_app.hwnd, g_app.pendingShowCmd);
  UpdateWindow(g_app.hwnd);
  if (g_app.controller) {
    g_app.controller->put_IsVisible(TRUE);
    ResizeWebView();
  }
  SetForegroundWindow(g_app.hwnd);
  if (g_app.splashHwnd) {
    DestroyWindow(g_app.splashHwnd);
    g_app.splashHwnd = nullptr;
  }
}

namespace {

constexpr UINT_PTR TIMER_SPLASH_ANIM = 77;
ULONGLONG g_splashStartTick = 0;

inline float Clamp01(float v) {
  return v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v);
}

inline float SmoothStep(float e0, float e1, float x) {
  float t = Clamp01((x - e0) / (e1 - e0));
  return t * t * (3.0f - 2.0f * t);
}

void RenderAnimatedPelagicSplash(HDC dstDc, int w, int h, UINT dpi, float tSec) {
  if (w <= 0 || h <= 0) return;

  BITMAPINFO bmi{};
  bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  bmi.bmiHeader.biWidth = w;
  bmi.bmiHeader.biHeight = -h; // top-down DIB
  bmi.bmiHeader.biPlanes = 1;
  bmi.bmiHeader.biBitCount = 32;
  bmi.bmiHeader.biCompression = BI_RGB;

  void* bits = nullptr;
  HDC memDc = CreateCompatibleDC(dstDc);
  HBITMAP dib = CreateDIBSection(memDc, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
  if (!dib || !bits) {
    if (dib) DeleteObject(dib);
    DeleteDC(memDc);
    return;
  }
  HGDIOBJ oldBmp = SelectObject(memDc, dib);
  uint32_t* px = static_cast<uint32_t*>(bits);

  // 9 radial god-rays matching build/icon.png's rich fanning sunbeams from top-center
  struct RadialRay {
    float angle;      // radians from straight down
    float width;      // angular half-width (radians)
    float intensity;
    float phase;
    float speed;
    float sway;
  };
  constexpr int kRayCount = 9;
  const RadialRay rays[kRayCount] = {
      {-0.74f, 0.085f, 0.42f, 0.6f, 0.85f, 0.032f},
      {-0.55f, 0.080f, 0.58f, 2.1f, 0.95f, 0.036f},
      {-0.37f, 0.072f, 0.74f, 3.8f, 1.05f, 0.030f},
      {-0.19f, 0.068f, 0.86f, 1.2f, 1.15f, 0.028f},
      {-0.02f, 0.065f, 0.98f, 0.0f, 1.10f, 0.026f},
      {+0.15f, 0.068f, 0.86f, 2.9f, 1.18f, 0.028f},
      {+0.33f, 0.074f, 0.74f, 4.7f, 1.00f, 0.032f},
      {+0.52f, 0.082f, 0.58f, 1.5f, 0.92f, 0.035f},
      {+0.72f, 0.088f, 0.40f, 5.4f, 0.82f, 0.030f},
  };

  float curAngle[kRayCount];
  float invW2[kRayCount];
  float curAlpha[kRayCount];
  for (int k = 0; k < kRayCount; ++k) {
    float s1 = std::sin(tSec * rays[k].speed + rays[k].phase);
    float s2 = std::sin(tSec * (rays[k].speed * 1.57f) + rays[k].phase * 1.3f);
    curAngle[k] = rays[k].angle + s1 * rays[k].sway + s2 * (rays[k].sway * 0.28f);
    invW2[k] = 1.0f / (rays[k].width * rays[k].width);
    curAlpha[k] = rays[k].intensity * (0.80f + 0.20f * s2);
  }

  const float invW = 1.0f / static_cast<float>(w);
  const float invH = 1.0f / static_cast<float>(h);
  const float srcU = 0.485f + 0.015f * std::sin(tSec * 0.75f);
  const float srcV = -0.11f;
  const float breath = 0.90f + 0.10f * std::sin(tSec * 1.4f);

  for (int y = 0; y < h; ++y) {
    const float v = static_cast<float>(y) * invH;
    const float dy = v - srcV;
    // Deep pelagic ocean vertical gradient matching build/icon.png
    const float baseR = 11.0f * (1.0f - v) + 4.0f * v;
    const float baseG = 38.0f * (1.0f - v) + 12.0f * v;
    const float baseB = 72.0f * (1.0f - v) + 24.0f * v;

    uint32_t* row = px + y * w;
    for (int x = 0; x < w; ++x) {
      const float u = static_cast<float>(x) * invW;
      const float dx = u - srcU;
      const float ang = std::atan2(dx, dy);
      const float dist = std::sqrt(dx * dx + dy * dy);

      // Sum 9 distinct radial sunbeams with crisp dark-navy gaps between shafts
      float beamSum = 0.0f;
      for (int k = 0; k < kRayCount; ++k) {
        const float da = ang - curAngle[k];
        const float g = std::exp(-da * da * invW2[k]);
        beamSum += g * curAlpha[k];
      }

      // Smooth radial depth attenuation + subtle downward caustic shimmer
      const float depthFade = std::exp(-dist * 1.45f) * Clamp01(1.12f - v * 0.78f);
      const float caustic =
          0.92f + 0.08f * std::sin(ang * 16.0f - tSec * 2.0f + dist * 6.0f);
      const float raysLight = beamSum * depthFade * caustic;

      // Intense white-cyan convergence glow right at the top water surface
      const float coreGlow = std::exp(-dist * dist * 16.0f) * breath * 1.15f;

      // Tone-map into luminous white-cyan near the top -> azure mid -> deep ocean
      const float rawL = raysLight * 0.92f + coreGlow;
      const float l = Clamp01(1.0f - std::exp(-rawL * 1.35f));
      const float hot = Clamp01((rawL - 0.85f) * 0.75f);

      const float cyanR = 72.0f + 183.0f * hot;
      const float cyanG = 196.0f + 59.0f * hot;
      const float cyanB = 250.0f + 5.0f * hot;

      float r = baseR + (cyanR - baseR) * l;
      float g = baseG + (cyanG - baseG) * l;
      float b = baseB + (cyanB - baseB) * l;

      // Subtle 1px luminous border matching build/icon.png
      if (x == 0 || y == 0 || x == w - 1 || y == h - 1) {
        r = r * 0.65f + 150.0f * 0.35f;
        g = g * 0.65f + 215.0f * 0.35f;
        b = b * 0.65f + 248.0f * 0.35f;
      }

      const uint32_t ri = static_cast<uint32_t>(r > 255.0f ? 255.0f : (r < 0.0f ? 0.0f : r));
      const uint32_t gi = static_cast<uint32_t>(g > 255.0f ? 255.0f : (g < 0.0f ? 0.0f : g));
      const uint32_t bi = static_cast<uint32_t>(b > 255.0f ? 255.0f : (b < 0.0f ? 0.0f : b));
      row[x] = (0xFFu << 24) | (ri << 16) | (gi << 8) | bi;
    }
  }

  // Draw crisp "Pelagic" wordmark centered inside the illuminated icon
  auto sc = [dpi](int v) { return MulDiv(v, dpi, 96); };
  SetBkMode(memDc, TRANSPARENT);
  HFONT titleFont = CreateFontW(
      -sc(30), 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE,
      DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
      CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");
  HGDIOBJ oldFont = SelectObject(memDc, titleFont);

  RECT shadowRc{0, sc(2), w, h + sc(2)};
  SetTextColor(memDc, RGB(4, 12, 26));
  DrawTextW(memDc, L"Pelagic", -1, &shadowRc, DT_CENTER | DT_SINGLELINE | DT_VCENTER);

  RECT titleRc{0, 0, w, h};
  SetTextColor(memDc, RGB(244, 250, 255));
  DrawTextW(memDc, L"Pelagic", -1, &titleRc, DT_CENTER | DT_SINGLELINE | DT_VCENTER);

  SelectObject(memDc, oldFont);
  DeleteObject(titleFont);

  // Atomic zero-flicker blit
  BitBlt(dstDc, 0, 0, w, h, memDc, 0, 0, SRCCOPY);

  SelectObject(memDc, oldBmp);
  DeleteObject(dib);
  DeleteDC(memDc);
}

} // namespace

LRESULT CALLBACK SplashWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_CREATE: {
      BOOL dark = TRUE;
      DwmSetWindowAttribute(hwnd, 20, &dark, sizeof(dark));
      DWORD corner = 2; // DWMWCP_ROUND
      DwmSetWindowAttribute(hwnd, 33, &corner, sizeof(corner));
      g_splashStartTick = GetTickCount64();
      SetTimer(hwnd, TIMER_SPLASH_ANIM, 16, nullptr);
      return 0;
    }
    case WM_ERASEBKGND:
      return 1;
    case WM_TIMER:
      if (wParam == TIMER_SPLASH_ANIM) {
        InvalidateRect(hwnd, nullptr, FALSE);
        return 0;
      }
      break;
    case WM_DESTROY:
      KillTimer(hwnd, TIMER_SPLASH_ANIM);
      return 0;
    case WM_PAINT: {
      PAINTSTRUCT ps{};
      HDC hdc = BeginPaint(hwnd, &ps);
      RECT rc{};
      GetClientRect(hwnd, &rc);
      const int w = rc.right - rc.left;
      const int h = rc.bottom - rc.top;
      UINT dpi = GetDpiForWindow(hwnd);
      if (dpi == 0) dpi = 96;
      const float tSec = static_cast<float>(GetTickCount64() - g_splashStartTick) * 0.001f;
      RenderAnimatedPelagicSplash(hdc, w, h, dpi, tSec);
      EndPaint(hwnd, &ps);
      return 0;
    }
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

HWND CreateSplashWindow(HINSTANCE hInstance) {
  WNDCLASSEXW sc{};
  sc.cbSize = sizeof(sc);
  sc.lpfnWndProc = SplashWndProc;
  sc.hInstance = hInstance;
  sc.hCursor = LoadCursorW(nullptr, IDC_APPSTARTING);
  sc.lpszClassName = kSplashClass;
  RegisterClassExW(&sc);

  int screenW = GetSystemMetrics(SM_CXSCREEN);
  int screenH = GetSystemMetrics(SM_CYSCREEN);
  HDC screenDc = GetDC(nullptr);
  int dpi = screenDc ? GetDeviceCaps(screenDc, LOGPIXELSX) : 96;
  if (screenDc) ReleaseDC(nullptr, screenDc);

  int w = MulDiv(240, dpi, 96);
  int h = MulDiv(240, dpi, 96);
  int x = (screenW - w) / 2;
  int y = (screenH - h) / 2;

  HWND splash = CreateWindowExW(
      WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
      kSplashClass,
      L"Pelagic",
      WS_POPUP | WS_VISIBLE,
      x, y, w, h,
      nullptr, nullptr, hInstance, nullptr);
  if (splash) {
    UpdateWindow(splash);
  }
  return splash;
}

std::wstring GetExeDir() {
  wchar_t buf[MAX_PATH * 4]{};
  DWORD len = GetModuleFileNameW(nullptr, buf, ARRAYSIZE(buf));
  std::wstring path(buf, len);
  auto slash = path.find_last_of(L"\\/");
  if (slash != std::wstring::npos) {
    path.resize(slash);
  }
  return path;
}

std::wstring GetPelagicAppDataDir() {
  PWSTR localAppData = nullptr;
  std::wstring dir;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &localAppData)) &&
      localAppData) {
    dir = std::wstring(localAppData) + L"\\Pelagic";
    CoTaskMemFree(localAppData);
  } else {
    dir = GetExeDir();
  }
  return dir;
}

std::wstring GetWebViewUserDataDir() {
  PWSTR localAppData = nullptr;
  std::wstring dir;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &localAppData)) &&
      localAppData) {
    dir = std::wstring(localAppData) + L"\\Pelagic\\WebView2";
    CoTaskMemFree(localAppData);
  } else {
    dir = GetExeDir() + L"\\WebView2Data";
  }
  return dir;
}

std::wstring GetEnvVarW(const wchar_t* name) {
  DWORD len = GetEnvironmentVariableW(name, nullptr, 0);
  if (len == 0) return L"";
  std::wstring val(len, L'\0');
  GetEnvironmentVariableW(name, val.data(), len);
  if (!val.empty() && val.back() == L'\0') val.pop_back();
  return val;
}

// Only the embedded app origin (or the optional dev server) may navigate / talk to the native bridge.
bool IsAllowedAppUri(const std::wstring& uri) {
  if (uri == L"https://pelagic.app" || uri.rfind(L"https://pelagic.app/", 0) == 0) return true;
  const std::wstring devUrl = GetEnvVarW(L"PELAGIC_DEV_URL");
  if (!devUrl.empty()) {
    // Compare scheme://host[:port] of the dev server
    size_t schemeEnd = devUrl.find(L"://");
    size_t pathStart = schemeEnd == std::wstring::npos ? std::wstring::npos : devUrl.find(L'/', schemeEnd + 3);
    const std::wstring origin = pathStart == std::wstring::npos ? devUrl : devUrl.substr(0, pathStart);
    if (uri == origin || uri.rfind(origin + L"/", 0) == 0) return true;
  }
  return false;
}

void PostJsonReplyFromAnyThread(const json& reply) {
  if (g_app.closing.load() || !g_app.hwnd) return;
  auto* payload = new std::string(reply.dump());
  if (!PostMessageW(g_app.hwnd, WM_APP_IPC_REPLY, 0, reinterpret_cast<LPARAM>(payload))) {
    delete payload;
  }
}

void SendReplyOnUiThread(const std::string& jsonUtf8) {
  if (!g_app.webview || g_app.closing.load()) return;
  std::wstring wide = pelagic::Utf8ToWide(jsonUtf8);
  g_app.webview->PostWebMessageAsJson(wide.c_str());
}

void NotifyMaximizedState() {
  if (!g_app.webview || !g_app.hwnd || g_app.closing.load()) return;
  bool isMax = IsZoomed(g_app.hwnd) != FALSE;
  if (isMax == g_app.lastMaximized) return;
  g_app.lastMaximized = isMax;
  std::wstring script =
      L"window.dispatchEvent(new CustomEvent('pelagic-maximized',{detail:" +
      std::wstring(isMax ? L"true" : L"false") + L"}));";
  g_app.webview->ExecuteScript(script.c_str(), nullptr);
}

json ScanFolderToJson(const std::string& folderPath,
                      bool streamBatches,
                      bool* outAccessible = nullptr) {
  auto allFiles = pelagic::ScanFolderParallelStream(
      folderPath,
      streamBatches
          ? std::function<void(const std::vector<pelagic::ScannedFileInfo>&)>(
                [&folderPath](const std::vector<pelagic::ScannedFileInfo>& batch) {
                  json arr = json::array();
                  for (const auto& f : batch) {
                    arr.push_back(json{{"path", f.path}, {"mtimeMs", f.mtimeMs}});
                  }
                  PostJsonReplyFromAnyThread(json{
                      {"type", "scan-batch"},
                      {"folderPath", folderPath},
                      {"files", arr},
                  });
                })
          : nullptr,
      outAccessible);
  json arr = json::array();
  for (const auto& f : allFiles) {
    arr.push_back(json{{"path", f.path}, {"mtimeMs", f.mtimeMs}});
  }
  return arr;
}

void HandleWebMessage(const std::wstring& rawJsonW,
                      const std::vector<std::wstring>& droppedPaths = {}) {
  std::string rawUtf8 = pelagic::WideToUtf8(rawJsonW);
  json msg;
  try {
    msg = json::parse(rawUtf8);
  } catch (...) {
    return;
  }

  if (!msg.is_object() || !msg.contains("method")) return;
  const std::string method = msg.value("method", "");
  const int64_t id = msg.value("id", static_cast<int64_t>(-1));
  const json args = msg.contains("args") && msg["args"].is_array() ? msg["args"] : json::array();

  // Drag & drop files/folders from Windows Explorer via WebView2 AdditionalObjects
  if (method == "handleDropFiles") {
    std::vector<std::string> dirPaths;
    std::vector<std::string> filePaths;
    for (const auto& wp : droppedPaths) {
      DWORD attr = GetFileAttributesW(wp.c_str());
      if (attr == INVALID_FILE_ATTRIBUTES) continue;
      if (attr & FILE_ATTRIBUTE_DIRECTORY) {
        dirPaths.push_back(pelagic::WideToUtf8(wp));
      } else {
        auto dot = wp.find_last_of(L'.');
        if (dot != std::wstring::npos) {
          std::wstring ext = wp.substr(dot);
          for (auto& c : ext) {
            if (c >= L'A' && c <= L'Z') c = static_cast<wchar_t>(c - L'A' + L'a');
          }
          if (ext == L".raf" || ext == L".arw" || ext == L".cr2" || ext == L".cr3" ||
              ext == L".nef" || ext == L".nrw" || ext == L".orf" || ext == L".rw2" ||
              ext == L".dng" || ext == L".pef" || ext == L".srw" ||
              ext == L".jpg" || ext == L".jpeg" || ext == L".png" || ext == L".webp") {
            filePaths.push_back(pelagic::WideToUtf8(wp));
          }
        }
      }
    }

    std::thread([id, dirPaths = std::move(dirPaths), filePaths = std::move(filePaths)]() {
      CoInitializeEx(nullptr, COINIT_MULTITHREADED);
      json foldersJson = json::array();
      for (const auto& dp : dirPaths) {
        json files = ScanFolderToJson(dp, true);
        foldersJson.push_back(json{{"folderPath", dp}, {"files", files}});
      }
      CoUninitialize();
      PostJsonReplyFromAnyThread(json{
          {"id", id},
          {"ok", true},
          {"result", {{"folders", foldersJson}, {"files", filePaths}}},
      });
    }).detach();
    return;
  }

  // Synchronous window-control commands
  if (method == "windowMinimize") {
    ShowWindow(g_app.hwnd, SW_MINIMIZE);
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "windowToggleMaximize") {
    ShowWindow(g_app.hwnd, IsZoomed(g_app.hwnd) ? SW_RESTORE : SW_MAXIMIZE);
    NotifyMaximizedState();
    if (id >= 0) {
      SendReplyOnUiThread(
          json{{"id", id}, {"ok", true}, {"result", IsZoomed(g_app.hwnd) != FALSE}}.dump());
    }
    return;
  }
  if (method == "windowClose") {
    PostMessageW(g_app.hwnd, WM_CLOSE, 0, 0);
    return;
  }
  if (method == "windowStartDrag") {
    ReleaseCapture();
    PostMessageW(g_app.hwnd, WM_NCLBUTTONDOWN, HTCAPTION, 0);
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "windowIsMaximized") {
    if (id >= 0) {
      SendReplyOnUiThread(
          json{{"id", id}, {"ok", true}, {"result", IsZoomed(g_app.hwnd) != FALSE}}.dump());
    }
    return;
  }

  // UI-thread modal dialogs
  if (method == "openFilesDialog") {
    json res = pelagic::HandleOpenFilesDialog(g_app.hwnd);
    SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", res}}.dump());
    return;
  }
  if (method == "openFolderDialog") {
    std::string folderPath = pelagic::ShowOpenFolderDialog(g_app.hwnd);
    if (folderPath.empty()) {
      SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", nullptr}}.dump());
      return;
    }
    // Parallel multi-threaded NAS scan with 500-file real-time streaming batches!
    std::thread([id, folderPath]() {
      CoInitializeEx(nullptr, COINIT_MULTITHREADED);
      json arr = ScanFolderToJson(folderPath, true);
      CoUninitialize();
      PostJsonReplyFromAnyThread(json{
          {"id", id},
          {"ok", true},
          {"result", {{"folderPath", folderPath}, {"files", arr}}},
      });
    }).detach();
    return;
  }
  if (method == "saveExportFile") {
    std::string defaultName = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "pelagic_export.jpg";
    std::string dataUrl = args.size() > 1 && args[1].is_string() ? args[1].get<std::string>() : "";
    json res = pelagic::HandleSaveExportFile(g_app.hwnd, defaultName, dataUrl);
    SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", res}}.dump());
    return;
  }
  if (method == "pickExportFolderDialog") {
    std::string dirPath = pelagic::ShowExportFolderDialog(g_app.hwnd);
    if (dirPath.empty()) {
      SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", nullptr}}.dump());
    } else {
      SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", dirPath}}.dump());
    }
    return;
  }
  if (method == "writeExportFileToDir") {
    std::string dirPath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    std::string fileName = args.size() > 1 && args[1].is_string() ? args[1].get<std::string>() : "";
    std::string dataUrl = args.size() > 2 && args[2].is_string() ? args[2].get<std::string>() : "";
    std::thread([id, dirPath = std::move(dirPath), fileName = std::move(fileName),
                 dataUrl = std::move(dataUrl)]() {
      json res = pelagic::HandleWriteExportFileToDir(dirPath, fileName, dataUrl);
      PostJsonReplyFromAnyThread(json{{"id", id}, {"ok", true}, {"result", res}});
    }).detach();
    return;
  }

  // Async background worker methods (safe to run concurrently for NAS thumbnails & scans)
  if (method == "checkRawEngine") {
    SendReplyOnUiThread(
        json{{"id", id}, {"ok", true}, {"result", pelagic::HandleCheckRawEngine()}}.dump());
    return;
  }
  if (method == "getCachedFolderIndex") {
    std::string folderPath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    std::thread([id, folderPath]() {
      // Zero-copy passthrough: skip JSON parse + re-dump for multi-MB folder caches (~1ms!)
      std::string rawArr = pelagic::HandleGetCachedFolderIndexRaw(folderPath);
      if (g_app.closing.load() || !g_app.hwnd) return;
      auto* payload = new std::string(
          "{\"id\":" + std::to_string(id) + ",\"ok\":true,\"result\":" + rawArr + "}");
      if (!PostMessageW(g_app.hwnd, WM_APP_IPC_REPLY, 0, reinterpret_cast<LPARAM>(payload))) {
        delete payload;
      }
    }).detach();
    return;
  }
  if (method == "scanFolder") {
    std::string folderPath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    bool stream = args.size() > 1 && args[1].is_boolean() ? args[1].get<bool>() : false;
    std::thread([id, folderPath, stream]() {
      CoInitializeEx(nullptr, COINIT_MULTITHREADED);
      bool accessible = false;
      json arr = ScanFolderToJson(folderPath, stream, &accessible);
      CoUninitialize();
      if (!accessible) {
        PostJsonReplyFromAnyThread(json{{"id", id}, {"ok", false}, {"error", "FOLDER_UNREACHABLE"}});
      } else {
        PostJsonReplyFromAnyThread(json{{"id", id}, {"ok", true}, {"result", arr}});
      }
    }).detach();
    return;
  }
  if (method == "loadPhotoMeta") {
    std::string filePath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    std::thread([id, filePath]() {
      CoInitializeEx(nullptr, COINIT_MULTITHREADED);
      json res = pelagic::HandleLoadPhotoMeta(filePath);
      CoUninitialize();
      PostJsonReplyFromAnyThread(json{{"id", id}, {"ok", true}, {"result", res}});
    }).detach();
    return;
  }
  if (method == "savePhotoMeta") {
    std::string filePath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    int w = args.size() > 1 && args[1].is_number() ? args[1].get<int>() : 0;
    int h = args.size() > 2 && args[2].is_number() ? args[2].get<int>() : 0;
    int64_t dtMs = args.size() > 3 && args[3].is_number() ? args[3].get<int64_t>() : 0;
    std::string exifJson = args.size() > 4 && args[4].is_string() ? args[4].get<std::string>() : "";
    g_dbQueue.Enqueue([filePath = std::move(filePath), w, h, dtMs, exifJson = std::move(exifJson)]() {
      pelagic::UpsertPhotoMetaInDb(filePath, w, h, dtMs, exifJson);
    });
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "savePhotoEdits") {
    std::string filePath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    std::string editsJson = args.size() > 1 && args[1].is_string() ? args[1].get<std::string>() : "";
    g_dbQueue.Enqueue([filePath = std::move(filePath), editsJson = std::move(editsJson)]() {
      pelagic::SavePhotoEditsInDb(filePath, editsJson);
    });
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "savePhotoEditsBatch") {
    std::vector<std::string> paths;
    if (args.size() > 0 && args[0].is_array()) {
      paths.reserve(args[0].size());
      for (const auto& v : args[0]) {
        if (v.is_string()) paths.push_back(v.get<std::string>());
      }
    }
    std::string editsJson = args.size() > 1 && args[1].is_string() ? args[1].get<std::string>() : "";
    g_dbQueue.Enqueue([paths = std::move(paths), editsJson = std::move(editsJson)]() {
      pelagic::SavePhotoEditsBatchInDb(paths, editsJson);
    });
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "setThumbGeneration") {
    uint64_t gen = args.size() > 0 && args[0].is_number() ? args[0].get<uint64_t>() : 0;
    if (gen > 0) g_thumbPool.SetActiveGeneration(gen, g_app.hwnd);
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "prewarmThumbs") {
    std::vector<std::string> paths;
    if (args.size() > 0 && args[0].is_array()) {
      paths.reserve(args[0].size());
      for (const auto& v : args[0]) {
        if (v.is_string()) paths.push_back(v.get<std::string>());
      }
    }
    g_thumbPrewarmer.SetTargets(std::move(paths));
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "savePhotoLocation") {
    std::string filePath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    std::string locName = args.size() > 1 && args[1].is_string() ? args[1].get<std::string>() : "";
    g_dbQueue.Enqueue([filePath = std::move(filePath), locName = std::move(locName)]() {
      pelagic::SavePhotoLocationInDb(filePath, locName);
    });
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "savePhotoEmbedding") {
    std::string filePath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    std::string vecB64 = args.size() > 1 && args[1].is_string() ? args[1].get<std::string>() : "";
    g_dbQueue.Enqueue([filePath = std::move(filePath), vecB64 = std::move(vecB64)]() {
      pelagic::SavePhotoEmbeddingInDb(filePath, vecB64);
    });
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "loadPhotoEmbeddings") {
    std::thread([id]() {
      std::string rawArr = pelagic::QueryAllPhotoEmbeddingsRawJson();
      if (g_app.closing.load() || !g_app.hwnd) return;
      auto* payload = new std::string(
          "{\"id\":" + std::to_string(id) + ",\"ok\":true,\"result\":" + rawArr + "}");
      if (!PostMessageW(g_app.hwnd, WM_APP_IPC_REPLY, 0, reinterpret_cast<LPARAM>(payload))) {
        delete payload;
      }
    }).detach();
    return;
  }
  if (method == "clearPhotoEmbeddings") {
    g_dbQueue.Enqueue([]() { pelagic::ClearAllPhotoEmbeddingsInDb(); });
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "resetCatalogDb") {
    pelagic::CancelActiveScans();
    g_thumbPrewarmer.SetTargets({});
    g_thumbPrewarmer.PauseForMs(3000);
    g_dbQueue.Enqueue([id]() {
      pelagic::ResetCatalogDbInDb();
      pelagic::PruneThumbCache(0);
      if (id >= 0) {
        PostJsonReplyFromAnyThread(json{{"id", id}, {"ok", true}, {"result", true}});
      }
    });
    return;
  }
  if (method == "setUiLanguage") {
    std::string lang = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "ja";
    pelagic::SetUiLanguage(lang);
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "getAppDataDir") {
    std::string dirUtf8 = pelagic::WideToUtf8(GetPelagicAppDataDir());
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", dirUtf8}}.dump());
    return;
  }
  if (method == "openAppDataDir") {
    std::wstring dir = GetPelagicAppDataDir();
    CreateDirectoryW(dir.c_str(), nullptr);
    ShellExecuteW(nullptr, L"open", dir.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "revealInExplorer") {
    std::string filePath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    if (!filePath.empty()) {
      // Yield background NAS/HDD I/O for 5s so Explorer opens & selects the file much faster
      g_thumbPrewarmer.PauseForMs(5000);
      std::wstring wPath = pelagic::Utf8ToWide(filePath);
      wPath.erase(std::remove(wPath.begin(), wPath.end(), L'"'), wPath.end());
      for (auto& ch : wPath) {
        if (ch == L'/') ch = L'\\';
      }
      // Run SHOpenFolderAndSelectItems on an STA background thread (avoids spawning a new explorer.exe
      // and never blocks Pelagic's UI thread while SMB/NAS enumerates large folders)
      std::thread([wPath = std::move(wPath)]() {
        CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        bool opened = false;
        if (PIDLIST_ABSOLUTE pidl = ILCreateFromPathW(wPath.c_str())) {
          opened = SUCCEEDED(SHOpenFolderAndSelectItems(pidl, 0, nullptr, 0));
          ILFree(pidl);
        }
        if (!opened) {
          std::wstring params = L"/select,\"" + wPath + L"\"";
          ShellExecuteW(nullptr, L"open", L"explorer.exe", params.c_str(), nullptr, SW_SHOWNORMAL);
        }
        CoUninitialize();
      }).detach();
    }
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "deleteRootFolder") {
    std::string folderPath = args.size() > 0 && args[0].is_string() ? args[0].get<std::string>() : "";
    pelagic::CancelActiveScans();
    g_thumbPrewarmer.SetTargets({});
    g_dbQueue.Enqueue([folderPath = std::move(folderPath)]() {
      pelagic::DeleteRootFolderInDb(folderPath);
    });
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }
  if (method == "setPhotosTrashed") {
    std::vector<std::string> paths;
    if (args.size() > 0 && args[0].is_array()) {
      paths.reserve(args[0].size());
      for (const auto& v : args[0]) {
        if (v.is_string()) paths.push_back(v.get<std::string>());
      }
    }
    int trashedState = args.size() > 1 && args[1].is_number() ? args[1].get<int>() : 0;
    g_dbQueue.Enqueue([paths = std::move(paths), trashedState]() {
      pelagic::SetPhotosTrashedInDb(paths, trashedState);
    });
    if (id >= 0) SendReplyOnUiThread(json{{"id", id}, {"ok", true}, {"result", true}}.dump());
    return;
  }

  if (id >= 0) {
    SendReplyOnUiThread(
        json{{"id", id}, {"ok", false}, {"error", "Unknown method: " + method}}.dump());
  }
}

const wchar_t* kPreloadBridgeScript = LR"JS(
(function() {
  if (window.pelagicApi) return;
  let nextId = 1;
  const pending = new Map();

  window.chrome.webview.addEventListener('message', (event) => {
    const msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
    if (!msg) return;
    if (msg.type === 'scan-batch') {
      window.dispatchEvent(new CustomEvent('pelagic-scan-batch', { detail: msg }));
      return;
    }
    if (msg.type === 'gps-found') {
      window.dispatchEvent(new CustomEvent('pelagic-gps-found', { detail: msg }));
      return;
    }
    if (msg.type === 'prewarm-progress') {
      window.dispatchEvent(new CustomEvent('pelagic-prewarm-progress', { detail: msg }));
      return;
    }
    if (typeof msg.id !== 'number') return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      entry.reject(new Error(msg.error || 'Native bridge error'));
    }
  });

  function invoke(method, ...args) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      window.chrome.webview.postMessage({ id, method, args });
    });
  }

  function handleDropFiles(fileList) {
    return new Promise((resolve, reject) => {
      const files = Array.from(fileList || []);
      if (files.length === 0) {
        resolve({ folders: [], files: [] });
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      window.chrome.webview.postMessageWithAdditionalObjects(
        { id, method: 'handleDropFiles', args: [] },
        files
      );
    });
  }

  window.pelagicApi = {
    isElectron: true,
    isNativeShell: true,
    supportsBinaryMedia: true,
    platform: 'win32',
    getThumbUrl: (filePath) => 'https://pelagic.app/thumb?p=' + encodeURIComponent(filePath),
    getPhotoUrl: (filePath) => 'https://pelagic.app/photo?p=' + encodeURIComponent(filePath),
    getPhotoExportUrl: (filePath) =>
      'https://pelagic.app/photo?p=' + encodeURIComponent(filePath) + '&full=1',
    checkRawEngine: () => invoke('checkRawEngine'),
    openFilesDialog: () => invoke('openFilesDialog'),
    openFolderDialog: () => invoke('openFolderDialog'),
    getCachedFolderIndex: (folderPath) => invoke('getCachedFolderIndex', folderPath),
    scanFolder: (folderPath, stream) => invoke('scanFolder', folderPath, Boolean(stream)),
    loadPhotoMeta: (filePath) => invoke('loadPhotoMeta', filePath),
    savePhotoMeta: (filePath, w, h, dtMs, exifJson) =>
      invoke('savePhotoMeta', filePath, w, h, dtMs, exifJson),
    savePhotoEdits: (filePath, editsJson) => invoke('savePhotoEdits', filePath, editsJson),
    savePhotoEditsBatch: (filePaths, editsJson) =>
      invoke('savePhotoEditsBatch', filePaths, editsJson),
    setPhotosTrashed: (filePaths, state) => invoke('setPhotosTrashed', filePaths, state),
    deleteRootFolder: (folderPath) => invoke('deleteRootFolder', folderPath),
    setThumbGeneration: (gen) => invoke('setThumbGeneration', gen),
    prewarmThumbs: (filePaths) => invoke('prewarmThumbs', filePaths),
    savePhotoLocation: (filePath, locationName) => invoke('savePhotoLocation', filePath, locationName),
    savePhotoEmbedding: (filePath, vecB64) => invoke('savePhotoEmbedding', filePath, vecB64),
    loadPhotoEmbeddings: () => invoke('loadPhotoEmbeddings'),
    clearPhotoEmbeddings: () => invoke('clearPhotoEmbeddings'),
    resetCatalogDb: () => invoke('resetCatalogDb'),
    setUiLanguage: (lang) => invoke('setUiLanguage', lang),
    getAppDataDir: () => invoke('getAppDataDir'),
    openAppDataDir: () => invoke('openAppDataDir'),
    revealInExplorer: (filePath) => invoke('revealInExplorer', filePath),
    saveExportFile: (defaultName, dataUrl) => invoke('saveExportFile', defaultName, dataUrl),
    pickExportFolderDialog: () => invoke('pickExportFolderDialog'),
    writeExportFileToDir: (dirPath, fileName, dataUrl) =>
      invoke('writeExportFileToDir', dirPath, fileName, dataUrl),
    handleDropFiles,
    windowMinimize: () => invoke('windowMinimize'),
    windowToggleMaximize: () => invoke('windowToggleMaximize'),
    windowClose: () => invoke('windowClose'),
    windowStartDrag: () => invoke('windowStartDrag'),
    windowIsMaximized: () => invoke('windowIsMaximized'),
  };
})();
)JS";

void ResizeWebView() {
  if (!g_app.controller || !g_app.hwnd) return;
  RECT bounds{};
  GetClientRect(g_app.hwnd, &bounds);
  g_app.controller->put_Bounds(bounds);
}

void InitWebView2(HWND hwnd) {
  std::wstring userDataDir = GetWebViewUserDataDir();
  CreateCoreWebView2EnvironmentWithOptions(
      nullptr,
      userDataDir.c_str(),
      nullptr,
      Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
          [hwnd](HRESULT envHr, ICoreWebView2Environment* env) -> HRESULT {
            if (FAILED(envHr) || !env) {
              MessageBoxW(hwnd,
                          L"Microsoft Edge WebView2 Runtime が見つかりません。\n"
                          L"Microsoft Edge WebView2 Runtime をインストールしてください。",
                          L"Pelagic — 起動エラー",
                          MB_ICONERROR | MB_OK);
              PostQuitMessage(1);
              return envHr;
            }

            ComPtr<ICoreWebView2Environment> envPtr = env;
            env->CreateCoreWebView2Controller(
                hwnd,
                Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                    [hwnd, envPtr](HRESULT ctrlHr, ICoreWebView2Controller* controller) -> HRESULT {
                      if (FAILED(ctrlHr) || !controller) return ctrlHr;

                      g_app.controller = controller;
                      g_app.controller->get_CoreWebView2(&g_app.webview);
                      g_app.controller->put_IsVisible(TRUE);

                      // Set dark navy background color to eliminate white flash on startup
                      ComPtr<ICoreWebView2Controller2> ctrl2;
                      if (SUCCEEDED(g_app.controller.As(&ctrl2)) && ctrl2) {
                        COREWEBVIEW2_COLOR bg{255, 8, 12, 20}; // #080c14
                        ctrl2->put_DefaultBackgroundColor(bg);
                      }

                      ComPtr<ICoreWebView2Settings> settings;
                      if (SUCCEEDED(g_app.webview->get_Settings(&settings)) && settings) {
                        settings->put_IsStatusBarEnabled(FALSE);
                        settings->put_AreDefaultContextMenusEnabled(FALSE);
                        // DevTools only when running against a dev server (PELAGIC_DEV_URL)
                        settings->put_AreDevToolsEnabled(!GetEnvVarW(L"PELAGIC_DEV_URL").empty());
                        settings->put_IsZoomControlEnabled(FALSE);
                      }

                      // Inject window.pelagicApi before any page script runs
                      g_app.webview->AddScriptToExecuteOnDocumentCreated(
                          kPreloadBridgeScript, nullptr);

                      // Register JS -> C++ message handler (including dropped File objects via Args2)
                      g_app.webview->add_WebMessageReceived(
                          Callback<ICoreWebView2WebMessageReceivedEventHandler>(
                              [](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
                                // Reject messages from any origin other than the embedded app UI
                                LPWSTR srcUri = nullptr;
                                if (FAILED(args->get_Source(&srcUri)) || !srcUri) return S_OK;
                                const bool allowedSrc = IsAllowedAppUri(srcUri);
                                CoTaskMemFree(srcUri);
                                if (!allowedSrc) return S_OK;
                                LPWSTR rawJson = nullptr;
                                if (SUCCEEDED(args->get_WebMessageAsJson(&rawJson)) && rawJson) {
                                  std::wstring msg(rawJson);
                                  CoTaskMemFree(rawJson);

                                  std::vector<std::wstring> droppedPaths;
                                  ComPtr<ICoreWebView2WebMessageReceivedEventArgs2> args2;
                                  if (SUCCEEDED(args->QueryInterface(IID_PPV_ARGS(&args2))) && args2) {
                                    ComPtr<ICoreWebView2ObjectCollectionView> objs;
                                    if (SUCCEEDED(args2->get_AdditionalObjects(&objs)) && objs) {
                                      UINT count = 0;
                                      objs->get_Count(&count);
                                      for (UINT i = 0; i < count; ++i) {
                                        ComPtr<IUnknown> unk;
                                        if (SUCCEEDED(objs->GetValueAtIndex(i, &unk)) && unk) {
                                          ComPtr<ICoreWebView2File> fileObj;
                                          if (SUCCEEDED(unk.As(&fileObj)) && fileObj) {
                                            LPWSTR p = nullptr;
                                            if (SUCCEEDED(fileObj->get_Path(&p)) && p) {
                                              droppedPaths.emplace_back(p);
                                              CoTaskMemFree(p);
                                            }
                                          }
                                        }
                                      }
                                    }
                                  }

                                  HandleWebMessage(msg, droppedPaths);
                                }
                                return S_OK;
                              })
                              .Get(),
                          nullptr);

                      // Lock the WebView to the app origin: block external navigation
                      // (e.g. a dropped .html file or a stray link) and all popup windows.
                      g_app.webview->add_NavigationStarting(
                          Callback<ICoreWebView2NavigationStartingEventHandler>(
                              [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* navArgs) -> HRESULT {
                                LPWSTR navUri = nullptr;
                                if (SUCCEEDED(navArgs->get_Uri(&navUri)) && navUri) {
                                  const bool allowedNav = IsAllowedAppUri(navUri);
                                  CoTaskMemFree(navUri);
                                  if (!allowedNav) navArgs->put_Cancel(TRUE);
                                }
                                return S_OK;
                              })
                              .Get(),
                          nullptr);
                      g_app.webview->add_NewWindowRequested(
                          Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                              [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* winArgs) -> HRESULT {
                                winArgs->put_Handled(TRUE);
                                return S_OK;
                              })
                              .Get(),
                          nullptr);

                      ResizeWebView();

                      // Reveal main window and dismiss splash as soon as initial UI finishes loading
                      g_app.webview->add_NavigationCompleted(
                          Callback<ICoreWebView2NavigationCompletedEventHandler>(
                              [](ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs*) -> HRESULT {
                                ShowMainAndCloseSplash();
                                return S_OK;
                              })
                              .Get(),
                          nullptr);

                      // Determine UI source: dev server env var or embedded RCDATA assets (single-file EXE!)
                      std::wstring devUrl = GetEnvVarW(L"PELAGIC_DEV_URL");
                      if (!devUrl.empty()) {
                        g_app.webview->Navigate(devUrl.c_str());
                      } else {
                        g_app.webview->AddWebResourceRequestedFilter(
                            L"https://pelagic.app/*",
                            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);

                        g_app.webview->add_WebResourceRequested(
                            Callback<ICoreWebView2WebResourceRequestedEventHandler>(
                                [envPtr](ICoreWebView2*,
                                         ICoreWebView2WebResourceRequestedEventArgs* args) -> HRESULT {
                                  ComPtr<ICoreWebView2WebResourceRequest> req;
                                  if (FAILED(args->get_Request(&req)) || !req) return S_OK;
                                  LPWSTR uriW = nullptr;
                                  if (FAILED(req->get_Uri(&uriW)) || !uriW) return S_OK;
                                  std::string uri = pelagic::WideToUtf8(uriW);
                                  CoTaskMemFree(uriW);

                                  constexpr const char* kPrefix = "https://pelagic.app";
                                  if (uri.rfind(kPrefix, 0) != 0) return S_OK;
                                  std::string urlPath = uri.substr(std::strlen(kPrefix));

                                  // Fast HTTP streaming endpoint for all persisted AI embeddings (bypasses WebMessage IPC limits)
                                  if (urlPath == "/embeddings" || urlPath.rfind("/embeddings?", 0) == 0) {
                                    ComPtr<ICoreWebView2Deferral> deferral;
                                    if (FAILED(args->GetDeferral(&deferral)) || !deferral) return S_OK;
                                    auto* job = new PendingBinaryResource();
                                    job->env = envPtr;
                                    job->args = args;
                                    job->deferral = deferral;
                                    std::thread([job]() {
                                      if (!g_app.closing.load()) {
                                        std::string raw = pelagic::QueryAllPhotoEmbeddingsRawJson();
                                        job->bytes.assign(raw.begin(), raw.end());
                                        job->mime = "application/json; charset=utf-8";
                                        job->ok = true;
                                      }
                                      if (g_app.closing.load() || !g_app.hwnd ||
                                          !PostMessageW(g_app.hwnd, WM_APP_RESOURCE_READY, 0,
                                                        reinterpret_cast<LPARAM>(job))) {
                                        delete job;
                                      }
                                    }).detach();
                                    return S_OK;
                                  }

                                  // Zero-Base64 async binary streaming endpoints: /thumb?p=... & /photo?p=...
                                  const bool isThumbReq = urlPath.rfind("/thumb?p=", 0) == 0;
                                  const bool isPhotoReq = !isThumbReq && urlPath.rfind("/photo?p=", 0) == 0;
                                  if (isThumbReq || isPhotoReq) {
                                    std::string query = urlPath.substr(9);
                                    const bool fullRes = query.find("&full=1") != std::string::npos;
                                    uint64_t reqGen = 0;
                                    auto gPos = query.find("&g=");
                                    if (gPos != std::string::npos) {
                                      try {
                                        reqGen = std::stoull(query.substr(gPos + 3));
                                      } catch (...) {}
                                    }
                                    auto firstAmp = query.find('&');
                                    if (firstAmp != std::string::npos) {
                                      query.resize(firstAmp);
                                    }
                                    std::string filePath = pelagic::UrlDecode(query);
                                    ComPtr<ICoreWebView2Deferral> deferral;
                                    if (FAILED(args->GetDeferral(&deferral)) || !deferral) return S_OK;

                                    auto* job = new PendingBinaryResource();
                                    job->env = envPtr;
                                    job->args = args;
                                    job->deferral = deferral;

                                    if (isThumbReq) {
                                      g_thumbPool.Enqueue(job, std::move(filePath), reqGen, g_app.hwnd);
                                    } else {
                                      // High-res /photo requests bypass thumbnail pool for instant Edit/Export load!
                                      std::thread([job, filePath = std::move(filePath), fullRes]() {
                                        CoInitializeEx(nullptr, COINIT_MULTITHREADED);
                                        if (!g_app.closing.load()) {
                                          job->ok = pelagic::GetFullPhotoBinary(
                                              filePath, job->bytes, job->mime, fullRes);
                                        }
                                        CoUninitialize();
                                        if (g_app.closing.load() || !g_app.hwnd ||
                                            !PostMessageW(g_app.hwnd, WM_APP_RESOURCE_READY, 0,
                                                          reinterpret_cast<LPARAM>(job))) {
                                          delete job;
                                        }
                                      }).detach();
                                    }
                                    return S_OK;
                                  }

                                  const pelagic::EmbeddedAssetInfo* asset =
                                      pelagic::FindEmbeddedAsset(urlPath);
                                  if (!asset) {
                                    ComPtr<ICoreWebView2WebResourceResponse> notFound;
                                    if (SUCCEEDED(envPtr->CreateWebResourceResponse(
                                            nullptr, 404, L"Not Found",
                                            L"Content-Type: text/plain", &notFound))) {
                                      args->put_Response(notFound.Get());
                                    }
                                    return S_OK;
                                  }

                                  HMODULE hMod = GetModuleHandleW(nullptr);
                                  HRSRC hRes = FindResourceW(
                                      hMod, MAKEINTRESOURCEW(asset->resourceId), RT_RCDATA);
                                  if (!hRes) return S_OK;
                                  HGLOBAL hGlob = LoadResource(hMod, hRes);
                                  DWORD resSize = SizeofResource(hMod, hRes);
                                  const BYTE* resPtr =
                                      hGlob ? static_cast<const BYTE*>(LockResource(hGlob))
                                            : nullptr;
                                  if (!resPtr || resSize == 0) return S_OK;

                                  ComPtr<IStream> stream;
                                  if (asset->compressed) {
                                    std::vector<BYTE> inflated(asset->rawSize);
                                    mz_ulong outLen = static_cast<mz_ulong>(asset->rawSize);
                                    int zrc = mz_uncompress(
                                        inflated.data(), &outLen, resPtr,
                                        static_cast<mz_ulong>(resSize));
                                    if (zrc != MZ_OK || outLen == 0) {
                                      return S_OK;
                                    }
                                    stream.Attach(
                                        SHCreateMemStream(inflated.data(), static_cast<UINT>(outLen)));
                                  } else {
                                    stream.Attach(SHCreateMemStream(resPtr, resSize));
                                  }
                                  if (!stream) return S_OK;

                                  std::wstring headers =
                                      L"Content-Type: " + pelagic::Utf8ToWide(asset->mimeType) +
                                      L"\r\nCache-Control: no-cache";
                                  ComPtr<ICoreWebView2WebResourceResponse> resp;
                                  if (SUCCEEDED(envPtr->CreateWebResourceResponse(
                                          stream.Get(), 200, L"OK", headers.c_str(), &resp))) {
                                    args->put_Response(resp.Get());
                                  }
                                  return S_OK;
                                })
                                .Get(),
                            nullptr);

                        g_app.webview->Navigate(L"https://pelagic.app/index.html");
                      }

                      return S_OK;
                    })
                    .Get());
            return S_OK;
          })
          .Get());
}

std::wstring GetWindowStatePath() {
  PWSTR localAppData = nullptr;
  std::wstring dir;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &localAppData)) &&
      localAppData) {
    dir = std::wstring(localAppData) + L"\\Pelagic";
    CoTaskMemFree(localAppData);
  }
  if (dir.empty()) return {};
  SHCreateDirectoryExW(nullptr, dir.c_str(), nullptr);
  return dir + L"\\window_state.json";
}

void SaveWindowState(HWND hwnd) {
  if (!hwnd) return;
  auto path = GetWindowStatePath();
  if (path.empty()) return;
  WINDOWPLACEMENT wp{};
  wp.length = sizeof(wp);
  if (!GetWindowPlacement(hwnd, &wp)) return;
  bool maximized = (IsZoomed(hwnd) != FALSE) || (wp.showCmd == SW_SHOWMAXIMIZED);
  const RECT& rc = wp.rcNormalPosition;
  int w = rc.right - rc.left;
  int h = rc.bottom - rc.top;
  if (w < 400 || h < 300) return;
  json j = {
      {"maximized", maximized},
      {"x", rc.left},
      {"y", rc.top},
      {"w", w},
      {"h", h},
  };
  std::string out = j.dump();
  HANDLE hf = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                          FILE_ATTRIBUTE_NORMAL, nullptr);
  if (hf != INVALID_HANDLE_VALUE) {
    DWORD written = 0;
    WriteFile(hf, out.data(), static_cast<DWORD>(out.size()), &written, nullptr);
    CloseHandle(hf);
  }
}

void LoadWindowState(int& posX, int& posY, int& winW, int& winH, bool& maximized) {
  maximized = false;
  auto path = GetWindowStatePath();
  if (path.empty()) return;
  HANDLE hf = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                          FILE_ATTRIBUTE_NORMAL, nullptr);
  if (hf == INVALID_HANDLE_VALUE) return;
  LARGE_INTEGER sz{};
  std::string data;
  if (GetFileSizeEx(hf, &sz) && sz.QuadPart > 0 && sz.QuadPart < 16384) {
    data.resize(static_cast<size_t>(sz.QuadPart));
    DWORD read = 0;
    if (!ReadFile(hf, data.data(), static_cast<DWORD>(data.size()), &read, nullptr)) {
      data.clear();
    }
  }
  CloseHandle(hf);
  if (data.empty()) return;
  try {
    auto j = json::parse(data);
    maximized = j.value("maximized", false);
    int x = j.value("x", posX);
    int y = j.value("y", posY);
    int w = j.value("w", winW);
    int h = j.value("h", winH);
    int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
    int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
    int vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
    if (w >= 640 && h >= 480 && w <= vw + 100 && h <= vh + 100) {
      winW = w;
      winH = h;
      if (x + w > vx + 60 && x < vx + vw - 60 && y + h > vy + 60 && y < vy + vh - 60) {
        posX = x;
        posY = y;
      }
    }
  } catch (...) {
  }
}

LRESULT CALLBACK MainWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_CREATE: {
      // Dark mode frame & Windows 11 rounded corners
      BOOL dark = TRUE;
      DwmSetWindowAttribute(hwnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof(dark));
      DWORD corner = 2 /* DWMWCP_ROUND */;
      DwmSetWindowAttribute(hwnd, 33 /* DWMWA_WINDOW_CORNER_PREFERENCE */, &corner, sizeof(corner));
      // Extend 1px top border into client area so DWM keeps native window shadow
      MARGINS margins = {0, 0, 1, 0};
      DwmExtendFrameIntoClientArea(hwnd, &margins);
      return 0;
    }

    case WM_NCCALCSIZE: {
      if (wParam == TRUE && lParam != 0) {
        auto* params = reinterpret_cast<NCCALCSIZE_PARAMS*>(lParam);
        if (IsZoomed(hwnd)) {
          // When maximized, inset by frame thickness so content doesn't spill off-screen
          int frameX = GetSystemMetrics(SM_CXSIZEFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
          int frameY = GetSystemMetrics(SM_CYSIZEFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
          params->rgrc[0].left += frameX;
          params->rgrc[0].top += frameY;
          params->rgrc[0].right -= frameX;
          params->rgrc[0].bottom -= frameY;
        } else {
          // Keep standard left/right/bottom resize border, remove top caption bar
          int frameX = GetSystemMetrics(SM_CXSIZEFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
          int frameY = GetSystemMetrics(SM_CYSIZEFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
          params->rgrc[0].left += frameX;
          params->rgrc[0].right -= frameX;
          params->rgrc[0].bottom -= frameY;
        }
        return 0;
      }
      break;
    }

    case WM_GETMINMAXINFO: {
      auto* mmi = reinterpret_cast<MINMAXINFO*>(lParam);
      UINT dpi = GetDpiForWindow(hwnd);
      if (dpi == 0) dpi = 96;
      mmi->ptMinTrackSize.x = MulDiv(1120, dpi, 96);
      mmi->ptMinTrackSize.y = MulDiv(720, dpi, 96);
      return 0;
    }

    case WM_DPICHANGED: {
      auto* suggested = reinterpret_cast<const RECT*>(lParam);
      if (suggested) {
        SetWindowPos(hwnd, nullptr, suggested->left, suggested->top,
                     suggested->right - suggested->left,
                     suggested->bottom - suggested->top,
                     SWP_NOZORDER | SWP_NOACTIVATE);
      }
      ResizeWebView();
      return 0;
    }

    case WM_SHOWWINDOW: {
      if (wParam == TRUE && g_app.controller) {
        g_app.controller->put_IsVisible(TRUE);
        ResizeWebView();
      }
      break;
    }

    case WM_SIZE: {
      ResizeWebView();
      if (wParam == SIZE_MAXIMIZED || wParam == SIZE_RESTORED) {
        PostMessageW(hwnd, WM_APP_MAXIMIZE_NOTIFY, 0, 0);
      }
      return 0;
    }

    case WM_TIMER: {
      if (wParam == TIMER_SPLASH_FAILSAFE) {
        ShowMainAndCloseSplash();
        return 0;
      }
      break;
    }

    case WM_APP_MAXIMIZE_NOTIFY: {
      NotifyMaximizedState();
      return 0;
    }

    case WM_APP_IPC_REPLY: {
      auto* payload = reinterpret_cast<std::string*>(lParam);
      if (payload) {
        SendReplyOnUiThread(*payload);
        delete payload;
      }
      return 0;
    }

    case WM_APP_RESOURCE_READY: {
      auto* job = reinterpret_cast<PendingBinaryResource*>(lParam);
      if (job) {
        if (!g_app.closing.load() && job->env && job->args && job->deferral) {
          if (job->ok && !job->bytes.empty()) {
            ComPtr<IStream> stream;
            stream.Attach(SHCreateMemStream(job->bytes.data(),
                                            static_cast<UINT>(job->bytes.size())));
            if (stream) {
              std::wstring headers =
                  L"Content-Type: " + pelagic::Utf8ToWide(job->mime) +
                  L"\r\nCache-Control: public, max-age=86400"
                  L"\r\nAccess-Control-Allow-Origin: *";
              ComPtr<ICoreWebView2WebResourceResponse> resp;
              if (SUCCEEDED(job->env->CreateWebResourceResponse(
                      stream.Get(), 200, L"OK", headers.c_str(), &resp))) {
                job->args->put_Response(resp.Get());
              }
            }
          } else {
            ComPtr<ICoreWebView2WebResourceResponse> notFound;
            if (SUCCEEDED(job->env->CreateWebResourceResponse(
                    nullptr, 404, L"Not Found",
                    L"Content-Type: text/plain\r\nCache-Control: no-store", &notFound))) {
              job->args->put_Response(notFound.Get());
            }
          }
          job->deferral->Complete();
        }
        delete job;
      }
      return 0;
    }

    case WM_ERASEBKGND: {
      HDC hdc = reinterpret_cast<HDC>(wParam);
      RECT rc{};
      GetClientRect(hwnd, &rc);
      HBRUSH brush = CreateSolidBrush(RGB(8, 12, 20));
      FillRect(hdc, &rc, brush);
      DeleteObject(brush);
      return 1;
    }

    case WM_CLOSE: {
      SaveWindowState(hwnd);
      DestroyWindow(hwnd);
      return 0;
    }

    case WM_DESTROY: {
      g_app.closing.store(true);
      pelagic::CancelActiveScans();
      if (g_app.controller) {
        g_app.controller->Close();
        g_app.controller.Reset();
      }
      g_app.webview.Reset();
      PostQuitMessage(0);
      return 0;
    }
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

} // namespace

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR, int nCmdShow) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  // Show lightweight native splash immediately (~10ms) so launch feedback is instant!
  g_app.splashHwnd = CreateSplashWindow(hInstance);
  g_app.pendingShowCmd = nCmdShow;

  pelagic::InitCatalogDb();
  g_dbQueue.Start();
  g_thumbPool.Start(6);
  g_thumbPrewarmer.Start(2);

  // Low-priority background cache pruner (keeps thumb-cache under 2 GB automatically)
  std::thread([]() {
    std::this_thread::sleep_for(std::chrono::seconds(10));
    if (g_app.closing.load()) return;
    SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN);
    pelagic::PruneThumbCache(2ULL * 1024ULL * 1024ULL * 1024ULL);
    SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_END);
  }).detach();

  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.style = CS_HREDRAW | CS_VREDRAW;
  wc.lpfnWndProc = MainWndProc;
  wc.hInstance = hInstance;
  wc.hIcon = LoadIconW(hInstance, MAKEINTRESOURCEW(IDI_APP_ICON));
  wc.hIconSm = LoadIconW(hInstance, MAKEINTRESOURCEW(IDI_APP_ICON));
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hbrBackground = CreateSolidBrush(RGB(8, 12, 20));
  wc.lpszClassName = kWindowClass;
  RegisterClassExW(&wc);

  // Center 1480x920 window on primary monitor, overridden by saved window_state.json
  int screenW = GetSystemMetrics(SM_CXSCREEN);
  int screenH = GetSystemMetrics(SM_CYSCREEN);
  int winW = std::min(1480, screenW - 80);
  int winH = std::min(920, screenH - 80);
  int posX = std::max(0, (screenW - winW) / 2);
  int posY = std::max(0, (screenH - winH) / 2);
  bool startMaximized = false;
  LoadWindowState(posX, posY, winW, winH, startMaximized);
  if (startMaximized) {
    g_app.pendingShowCmd = SW_SHOWMAXIMIZED;
  }

  HWND hwnd = CreateWindowExW(
      0,
      kWindowClass,
      L"Pelagic",
      WS_OVERLAPPEDWINDOW,
      posX, posY, winW, winH,
      nullptr, nullptr, hInstance, nullptr);

  if (!hwnd) {
    CoUninitialize();
    return 1;
  }

  g_app.hwnd = hwnd;

  // Trigger WM_NCCALCSIZE before showing (keep hidden behind splash until WebView2 is ready)
  SetWindowPos(hwnd, nullptr, 0, 0, 0, 0,
               SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER);
  SetTimer(hwnd, TIMER_SPLASH_FAILSAFE, 4000, nullptr);

  // Kick off WebView2 environment creation immediately while splash is visible
  InitWebView2(hwnd);

  MSG msg{};
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  g_thumbPrewarmer.Stop();
  g_thumbPool.Stop();
  g_dbQueue.Stop();
  pelagic::CloseCatalogDb();
  CoUninitialize();
  return static_cast<int>(msg.wParam);
}
