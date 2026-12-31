@echo off
setlocal enabledelayedexpansion

cd /d "%~dp0\.."
set "REPO_ROOT=%CD%"

echo ========================================================
echo  Pelagic - Windows Installer Builder (C++ + WebView2)
echo ========================================================
echo.

:: 1. Build C++ Native App (or use existing build\Release\Pelagic.exe / release\win-native\Pelagic.exe)
set "BUILD_DIR="
if exist "%REPO_ROOT%\release\win-native\Pelagic.exe" (
    set "BUILD_DIR=%REPO_ROOT%\release\win-native"
) else if exist "%REPO_ROOT%\build-native\Release\Pelagic.exe" (
    set "BUILD_DIR=%REPO_ROOT%\build-native\Release"
)

if "%1"=="--rebuild" set "BUILD_DIR="

if "%BUILD_DIR%"=="" (
    echo [1/3] Building Web UI and Pelagic ^(Release x64^) with CMake...
    call npm run build
    if errorlevel 1 (
        echo [ERROR] npm run build failed.
        exit /b 1
    )
    node "%REPO_ROOT%\scripts\gen-embedded-ui.mjs"
    if errorlevel 1 (
        echo [ERROR] gen-embedded-ui.mjs failed.
        exit /b 1
    )
    cmake -S "%REPO_ROOT%" -B "%REPO_ROOT%\build-native" -A x64
    if errorlevel 1 (
        echo [ERROR] CMake configure failed.
        exit /b 1
    )
    cmake --build "%REPO_ROOT%\build-native" --config Release --target Pelagic -- /m
    if errorlevel 1 (
        echo [ERROR] CMake build failed.
        exit /b 1
    )
    set "BUILD_DIR=%REPO_ROOT%\build-native\Release"
) else (
    echo [1/3] Using existing build: %BUILD_DIR%
    echo       ^(Pass --rebuild to force a fresh Release build^)
)

:: 2. Locate Inno Setup Compiler (ISCC.exe)
echo [2/3] Locating Inno Setup Compiler (ISCC.exe)...
set "ISCC="
for %%P in (
    "%LocalAppData%\Programs\Inno Setup 6\ISCC.exe"
    "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe"
    "%ProgramFiles%\Inno Setup 6\ISCC.exe"
) do (
    if exist %%~P set "ISCC=%%~P"
)
if "%ISCC%"=="" (
    for /f "delims=" %%W in ('where iscc.exe 2^>nul') do set "ISCC=%%W"
)
if "%ISCC%"=="" (
    echo [ERROR] Inno Setup 6 ^(ISCC.exe^) was not found.
    echo         Install via: winget install JRSoftware.InnoSetup
    if not defined CI pause
    exit /b 1
)
echo       Found: %ISCC%

:: 3. Compile PelagicSetup.iss
echo [3/3] Compiling PelagicSetup installer...
"%ISCC%" "/DBuildDir=%BUILD_DIR%" "/DIconPath=%REPO_ROOT%\build\icon.ico" "/DOutDir=%REPO_ROOT%\installer\output" "/DLicenseDir=%REPO_ROOT%" "%REPO_ROOT%\installer\PelagicSetup.iss"
if errorlevel 1 (
    echo [ERROR] Inno Setup compilation failed.
    if not defined CI pause
    exit /b 1
)

echo.
echo ========================================================
echo  SUCCESS! Installer created in:
echo    %REPO_ROOT%\installer\output\
echo ========================================================
endlocal
