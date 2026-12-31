@echo off
rem rp.cmd - shim Windows untuk rp.py (tidak butuh Python di PATH selain python/py)
setlocal
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"
where py >nul 2>nul
if %ERRORLEVEL%==0 (
  py -3 "%~dp0rp.py" %*
) else (
  python "%~dp0rp.py" %*
)
exit /b %ERRORLEVEL%
