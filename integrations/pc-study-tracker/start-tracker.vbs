Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)

Function FindPythonW()
  Dim pyFile, ts, saved, localApp, progFiles, vers, v, candidate
  pyFile = scriptDir & "\python-path.txt"
  If fso.FileExists(pyFile) Then
    Set ts = fso.OpenTextFile(pyFile, 1)
    If Not ts.AtEndOfStream Then
      saved = Trim(ts.ReadLine)
    End If
    ts.Close
    If Len(saved) > 0 And fso.FileExists(saved) Then
      FindPythonW = saved
      Exit Function
    End If
  End If

  localApp = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
  progFiles = WshShell.ExpandEnvironmentStrings("%ProgramFiles%")
  vers = Array("315", "314", "313", "312", "311", "310", "39")

  For Each v In vers
    candidate = localApp & "\Programs\Python\Python" & v & "\pythonw.exe"
    If fso.FileExists(candidate) Then
      FindPythonW = candidate
      Exit Function
    End If
  Next

  For Each v In vers
    candidate = progFiles & "\Python" & v & "\pythonw.exe"
    If fso.FileExists(candidate) Then
      FindPythonW = candidate
      Exit Function
    End If
  Next

  For Each v In vers
    candidate = "C:\Python" & v & "\pythonw.exe"
    If fso.FileExists(candidate) Then
      FindPythonW = candidate
      Exit Function
    End If
  Next

  If fso.FileExists("C:\Windows\pyw.exe") Then
    FindPythonW = "C:\Windows\pyw.exe"
    Exit Function
  End If

  FindPythonW = "pythonw.exe"
End Function

pywPath = FindPythonW()
WshShell.Run """" & pywPath & """ """ & scriptDir & "\study_tracker_pc.py""", 0, False
