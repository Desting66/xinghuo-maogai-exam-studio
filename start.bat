@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  未找到 Node.js。请先安装 Node.js 18 或更高版本，然后重新运行本文件。
  echo  下载地址：https://nodejs.org/
  echo.
  pause
  exit /b 1
)

node server.mjs
if errorlevel 1 pause
