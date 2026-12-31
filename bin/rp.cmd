@echo off
rem rp.cmd — Windows wrapper so this bin folder can go straight on PATH.
setlocal
set "NODE_OPTS="
node "%~dp0rp.js" %*
exit /b %ERRORLEVEL%
