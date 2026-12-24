@echo off
cd /d "D:\projects\parcel"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is not installed or not in PATH.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo Failed to install dependencies.
    pause
    exit /b 1
  )
)

node server.js %*
if errorlevel 1 pause
