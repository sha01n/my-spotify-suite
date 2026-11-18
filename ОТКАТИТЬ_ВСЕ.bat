@echo off
chcp 65001 >nul
title Откат Spotify (Rollback)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1"
echo.
pause
