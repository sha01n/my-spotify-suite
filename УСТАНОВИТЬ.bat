@echo off
chcp 65001 >nul
title Установка Spotify Visualizer + CS2 Mode
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
echo.
pause
