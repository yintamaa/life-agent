@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
chcp 65001 >nul
".\bin\lifeagent.exe" init
if errorlevel 1 goto failed
echo Moki - Keep this window open. Press Ctrl+C to stop.
set "open=-open"
if "%LIFEAGENT_NO_OPEN%"=="1" set "open="
".\bin\lifeagent.exe" -config config.yaml %open%
if errorlevel 1 goto failed
exit /b 0
:failed
echo Moki could not start. See the error above and README.txt.
if not "%LIFEAGENT_NO_OPEN%"=="1" pause
exit /b 1
