; Pelagic — Windows Installer Script (Inno Setup 6)
; Usage: ISCC.exe "/DBuildDir=..." "/DIconPath=..." "/DOutDir=..." ["/DLicenseDir=..."] installer\PelagicSetup.iss

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#ifndef BuildDir
  #define BuildDir "..\release\win-native"
#endif
#ifndef IconPath
  #define IconPath "..\build\icon.ico"
#endif
#ifndef OutDir
  #define OutDir "output"
#endif
#ifndef LicenseDir
  #define LicenseDir ".."
#endif

[Setup]
AppId={{7D8B6E2A-4F31-4E9C-9C65-8B2E3A7F5D10}
AppName=Pelagic
AppVersion={#AppVersion}
AppVerName=Pelagic {#AppVersion}
AppPublisher=DOZING WHALE
DefaultDirName={commonpf}\Pelagic
DefaultGroupName=Pelagic
AllowNoIcons=yes
OutputDir={#OutDir}
OutputBaseFilename=Pelagic-Setup-{#AppVersion}-x64
SetupIconFile={#IconPath}
UninstallDisplayIcon={app}\Pelagic.exe
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin

[Languages]
Name: "japanese"; MessagesFile: "compiler:Languages\Japanese.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce

[Files]
Source: "{#BuildDir}\Pelagic.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#LicenseDir}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#LicenseDir}\THIRD_PARTY_LICENSES.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\Pelagic"; Filename: "{app}\Pelagic.exe"; IconFilename: "{app}\Pelagic.exe"
Name: "{group}\{cm:UninstallProgram,Pelagic}"; Filename: "{uninstallexe}"
Name: "{commondesktop}\Pelagic"; Filename: "{app}\Pelagic.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Pelagic.exe"; Description: "{cm:LaunchProgram,Pelagic}"; Flags: nowait postinstall skipifsilent

[CustomMessages]
japanese.RemoveUserData=カタログデータベース・設定・キャッシュ（%LocalAppData%\Pelagic）も削除しますか？%n%n※ 元の写真ファイルは削除されません。編集履歴やアルバムを残して再インストールする場合は「いいえ」を選択してください。
english.RemoveUserData=Also remove the catalog database, settings, and cache (%LocalAppData%\Pelagic)?%n%nOriginal photo files are never deleted. Choose "No" if you plan to reinstall and keep your edits and albums.

[Code]
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: string;
begin
  if (CurUninstallStep = usPostUninstall) and (not UninstallSilent) then
  begin
    DataDir := ExpandConstant('{localappdata}\Pelagic');
    if DirExists(DataDir) then
    begin
      if MsgBox(CustomMessage('RemoveUserData'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      begin
        DelTree(DataDir, True, True, True);
      end;
    end;
  end;
end;
