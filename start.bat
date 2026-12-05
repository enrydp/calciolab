@echo off
setlocal
chcp 65001 >nul
title Calcio Lab - Avvio

set "BACKEND=%~dp0backend"
set "FRONTEND=%~dp0frontend"

echo ==================================================
echo   Calcio Lab - Avvio Backend + Frontend
echo ==================================================
echo.

if not exist "%BACKEND%\.venv\Scripts\python.exe" (
    echo [ERRORE] Ambiente virtuale Python non trovato in:
    echo   %BACKEND%\.venv\Scripts\python.exe
    echo.
    pause
    exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
    echo [ERRORE] npm non trovato nel PATH. Installa Node.js e riprova.
    echo.
    pause
    exit /b 1
)

if not exist "%FRONTEND%\node_modules" (
    echo [INFO] Dipendenze frontend mancanti. Eseguo npm install...
    pushd "%FRONTEND%"
    call npm install
    if errorlevel 1 (
        popd
        echo [ERRORE] npm install fallito.
        pause
        exit /b 1
    )
    popd
)

echo Avvio Backend FastAPI (porta 8000)...
start "Calcio Lab - Backend" /D "%BACKEND%" cmd /k ".venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000"

echo Avvio Frontend React/Vite (porta 5173)...
start "Calcio Lab - Frontend" /D "%FRONTEND%" cmd /k "npm run dev"

echo.
echo Backend API:  http://127.0.0.1:8000/docs
echo Frontend App: http://localhost:5173
echo.
echo Apertura del browser tra 3 secondi...
timeout /t 3 /nobreak >nul
start "" "http://localhost:5173"

endlocal
