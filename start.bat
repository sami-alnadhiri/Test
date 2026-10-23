@echo off
cd /d "%~dp0"
title SceneGuard
where node >nul 2>nul || (echo Node.js is not installed. Run: winget install OpenJS.NodeJS.LTS & pause & exit /b 1)
where ffmpeg >nul 2>nul || (echo FFmpeg is not installed. Run: winget install Gyan.FFmpeg & pause & exit /b 1)
node tools\check-ai.mjs
echo.
echo Keep this window open while you watch. Close it to stop SceneGuard.
echo.
node src\server.js
pause