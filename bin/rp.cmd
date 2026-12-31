@echo off
rem rp.cmd — pembungkus Windows agar folder bin ini bisa langsung masuk PATH.
setlocal
set "NODE_OPTS="
node "%~dp0rp.js" %*
exit /b %ERRORLEVEL%
