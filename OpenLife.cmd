@echo off
cd /d "%~dp0"
if not exist "node_modules" (
  call npm.cmd ci
)
if not exist "dist\app.js" (
  node build.mjs
)
node launcher.mjs %*
if errorlevel 1 pause
