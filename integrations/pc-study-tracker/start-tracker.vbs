Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
pywPath = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\Python\Python315\pythonw.exe")
If Not fso.FileExists(pywPath) Then
  pywPath = "pythonw.exe"
End If
WshShell.Run """" & pywPath & """ """ & scriptDir & "\study_tracker_pc.py""", 0, False
